import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { root, sourceFiles } from './helpers/apps-script.mjs';

/**
 * INC-13 production-hardening tests.
 *
 * Covers tenant reminder pauses (boundaries, automatic resumption, Ledger
 * evidence), unresolved-operation suppression and evidence reconciliation,
 * scheduler/missed-run classification, backup/restore integrity, read-only data
 * readiness and the newly reachable owner-gated RPCs.
 */

// =====================================================================
// Minimal deterministic Apps Script runtime
// =====================================================================

class MockSheet {
  constructor(name, ss) {
    this.name = name;
    this.ss = ss || null;
    this.rows = [];
    this.lastRow_ = 1;
    this.lastCol_ = 0;
    this.writeCount = 0;
    this.failAt = 0;
  }
  getName() { return this.name; }
  setName(name) {
    if (this.ss) {
      delete this.ss.sheets[this.name];
      this.ss.sheets[name] = this;
    }
    this.name = name;
  }
  getLastRow() { return this.lastRow_; }
  getLastColumn() { return this.lastCol_; }
  getSpreadsheetTimeZone() { return 'America/New_York'; }
  getRange(row, col, numRows, numCols) {
    return new MockRange(this, row, col, numRows || 1, numCols || 1);
  }
  getDataRange() { return new MockRange(this, 1, 1, Math.max(this.lastRow_, 1), Math.max(this.lastCol_, 1)); }
  shouldFailWrite_() {
    if (this.failAt && this.writeCount === this.failAt) { return true; }
    return false;
  }
  setValuesAt(row, col, data) {
    this.writeCount++;
    if (this.shouldFailWrite_()) { throw new Error('INJECTED_WRITE_FAILURE:' + this.name); }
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
    if (this.shouldFailWrite_()) { throw new Error('INJECTED_WRITE_FAILURE:' + this.name); }
    for (let r = 0; r < numRows; r++) {
      const rowIndex = row + r - 1;
      if (!this.rows[rowIndex]) { continue; }
      for (let c = 0; c < numCols; c++) { this.rows[rowIndex][col + c - 1] = ''; }
    }
  }
  copyTo(targetSs) {
    const copy = targetSs.insertSheet(this.name);
    copy.rows = this.rows.map(row => row.slice());
    copy.lastRow_ = this.lastRow_;
    copy.lastCol_ = this.lastCol_;
    return copy;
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
  constructor(name, registry) {
    this.name = name;
    this.registry = registry;
    this.id = 'mock-' + Math.random().toString(36).slice(2);
    this.sheets = {};
    this.sheetList = [];
    if (registry) { registry.byId[this.id] = this; }
  }
  getId() { return this.id; }
  getName() { return this.name; }
  getSheetByName(name) { return this.sheets[name] || null; }
  insertSheet(name) {
    const sheet = new MockSheet(name, this);
    this.sheets[name] = sheet;
    this.sheetList.push(sheet);
    return sheet;
  }
  getSheets() { return this.sheetList; }
  deleteSheet(sheet) {
    if (sheet && sheet.name) {
      delete this.sheets[sheet.name];
      this.sheetList = this.sheetList.filter(s => s !== sheet);
    }
  }
}

function createRuntime(options = {}) {
  const lockState = { held: false };
  const registry = { byId: {}, driveUpdatedAt: {}, driveDescription: {} };
  const properties = {
    APP_ENV: 'DEV',
    ADMIN_EMAIL: 'owner@foundation.test',
    APP_TIME_ZONE: 'America/New_York',
    ...(options.properties || {}),
  };
  const active = options.active === undefined ? 'owner@foundation.test' : options.active;
  const effective = options.effective === undefined ? 'owner@foundation.test' : options.effective;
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
      getActiveSpreadsheet: () => options.ss || null,
      openById: (id) => {
        if (!registry.byId[id]) { throw new Error('Unknown spreadsheet ' + id); }
        return registry.byId[id];
      },
      create: (name) => new MockSpreadsheet(name, registry),
    },
    DriveApp: {
      getFileById: (id) => ({
        getId: () => id,
        getName: () => 'Mock backup',
        getLastUpdated: () => registry.driveUpdatedAt[id] || new Date('2026-01-01T00:00:00Z'),
        getDescription: () => registry.driveDescription[id] || '',
        setDescription: (value) => { registry.driveDescription[id] = value; },
      }),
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
      getActiveUser: () => ({ getEmail: () => active }),
      getEffectiveUser: () => ({ getEmail: () => effective }),
      getScriptTimeZone: () => 'America/New_York',
    },
    MailApp: { sendEmail: () => {} },
    GmailApp: {},
    UrlFetchApp: { fetch: () => ({}) },
    ScriptApp: {
      EventType: { CLOCK: 'CLOCK' },
      getProjectTriggers: () => (options.triggers || []),
    },
    Utilities: { sleep: () => {}, formatDate: () => '', computeDigest: () => [] },
    Logger: { log: () => {} },
    HtmlService: { createTemplateFromFile: () => ({ evaluate: () => ({}) }) },
  };
  const context = vm.createContext(sandbox);
  for (const path of sourceFiles) {
    vm.runInContext(readFileSync(`${root}${path}`, 'utf8'), context, { filename: path });
  }
  return { context, lock: lockState, registry, properties };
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

function rowFor(cols, object) {
  return cols.map(c => (object[c] !== undefined ? object[c] : ''));
}

function resetSheetRows(ss, tabName) {
  const sheet = ss.getSheetByName(tabName);
  if (!sheet) { return; }
  sheet.rows = [];
  sheet.lastRow_ = 1;
  sheet.lastCol_ = 0;
  sheet.writeCount = 0;
  sheet.failAt = 0;
}

function schedulerTrigger(id = 'trigger-active') {
  return {
    getHandlerFunction: () => 'dispatchScheduledChannels_',
    getEventType: () => 'CLOCK',
    getUniqueId: () => id,
  };
}

function schedulerEvidence(action, payload, at = '2026-09-01T08:00:00-04:00') {
  return {
    audit_id: 'AUD-' + (action === 'SCHEDULER_ACTIVATED' ? '10001' : '10002'),
    at,
    actor: 'owner@foundation.test',
    action,
    entity_type: 'SCHEDULER',
    entity_id: 'DAILY',
    reason: '',
    before_redacted: '',
    after_redacted: JSON.stringify({
      v: 1,
      event: action === 'SCHEDULER_ACTIVATED' ? 'ACTIVATED' : 'DEACTIVATED',
      handler: 'dispatchScheduledChannels_',
      trigger_id: 'trigger-active',
      time_zone: 'America/New_York',
      hour: 9,
      ...payload,
    }),
  };
}

function activationEvidence(firstExpected = '2026-09-01', at = '2026-09-01T08:00:00-04:00') {
  return schedulerEvidence('SCHEDULER_ACTIVATED', {
    first_expected_date: firstExpected,
    activated_at: at,
  }, at);
}

function deactivationEvidence(effectiveDate, at = '2026-11-20T08:00:00-05:00') {
  return schedulerEvidence('SCHEDULER_DEACTIVATED', {
    effective_date: effectiveDate,
    deactivated_at: at,
    removed_triggers: 1,
  }, at);
}

// =====================================================================
// CSV fixture loader (read-only; the files themselves are never changed)
// =====================================================================

function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  const src = text.replace(/^﻿/, '');
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; }
        else { quoted = false; }
      } else { field += ch; }
    } else if (ch === '"') { quoted = true; }
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else if (ch !== '\r') { field += ch; }
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows;
}

function loadCsvRows(name) {
  const raw = parseCsv(readFileSync(`${root}test-data/csv/${name}.csv`, 'utf8'));
  const headers = raw[0];
  return raw.slice(1).filter(row => row.some(value => value !== '')).map(row => {
    const object = {};
    headers.forEach((header, index) => { object[header] = row[index] === undefined ? '' : row[index]; });
    return object;
  });
}

const FIXTURE_TABS = ['Landlords', 'Properties', 'Tenants', 'Leases', 'Charges', 'Payments',
  'Allocations', 'FeePolicies', 'Reconciliation', 'Holds', 'Templates', 'SendLog',
  'RunLog', 'AuditLog', 'Settings', 'OutstandingRent'];

function fixtureData() {
  const data = {};
  for (const tab of FIXTURE_TABS) { data[tab] = loadCsvRows(tab); }
  return data;
}

function pureContext() {
  const context = vm.createContext({ console });
  for (const file of sourceFiles) {
    vm.runInContext(readFileSync(`${root}${file}`, 'utf8'), context, { filename: file });
  }
  return context;
}

const PURE = pureContext();
const FIXTURE = fixtureData();

function pausedFixture(tenantId, overrides) {
  const data = fixtureData();
  data.Tenants = data.Tenants.map(t => (t.tenant_id === tenantId
    ? { ...t, ...overrides } : t));
  return data;
}

function preview(data, runDate) {
  return plain(PURE.buildNotificationPreview_(data, runDate, {
    timeZone: 'America/New_York', nowIso: '2026-12-06T08:30:00-05:00',
  }));
}

function decisionsFor(result, noticeType, tenantId) {
  const workflow = result.workflows[noticeType];
  return (workflow ? workflow.decisions : []).filter(d => d.tenant_id === tenantId);
}

const OWNER_TENANT = 'T-001';

// =====================================================================
// A. Tenant reminder pauses
// =====================================================================

test('a tenant pause suppresses upcoming rent, overdue rent and renewal on both channels', () => {
  const data = pausedFixture(OWNER_TENANT, {
    reminders_paused: 'True', reminders_paused_reason: 'Travel', reminders_paused_until: '',
  });
  const schedules = [
    ['2026-11-25', 'UPCOMING_RENT'],
    ['2026-12-06', 'OVERDUE_RENT'],
    ['2026-10-20', 'LEASE_RENEWAL'],
  ];
  for (const [date, type] of schedules) {
    const result = preview(data, date);
    assert.equal(result.success, true, JSON.stringify(result.errors));
    const decisions = decisionsFor(result, type, OWNER_TENANT);
    assert.ok(decisions.length > 0, `${type} has decisions for ${OWNER_TENANT}`);
    for (const decision of decisions) {
      assert.equal(decision.decision, 'SUPPRESS', `${type} ${decision.channel} suppressed`);
      assert.equal(decision.reason_code, 'TENANT_REMINDERS_PAUSED');
    }
  }
});

test('the intended T-007/T-016 pause scenarios are enforceable without fixture changes', () => {
  const data = fixtureData();
  for (const tenant of data.Tenants) {
    if (tenant.tenant_id === 'T-007' || tenant.tenant_id === 'T-016') {
      tenant.reminders_paused = 'True';
      tenant.reminders_paused_reason = 'Fixture pause preference';
      tenant.reminders_paused_until = '';
    }
  }
  const result = preview(data, '2026-11-25');
  for (const tenantId of ['T-007', 'T-016']) {
    const decisions = decisionsFor(result, 'UPCOMING_RENT', tenantId);
    assert.ok(decisions.length > 0);
    assert.ok(decisions.every(d => d.reason_code === 'TENANT_REMINDERS_PAUSED'), tenantId);
  }
  assert.ok(decisionsFor(result, 'UPCOMING_RENT', 'T-001')
    .every(d => d.reason_code !== 'TENANT_REMINDERS_PAUSED'));
});

test('pause suppression takes precedence but preserves an SMS opt-out', () => {
  const data = pausedFixture(OWNER_TENANT, {
    reminders_paused: 'True', reminders_paused_reason: 'Paused',
    reminders_paused_until: '', sms_opt_out: 'True',
  });
  const paused = preview(data, '2026-11-25');
  const pausedSms = decisionsFor(paused, 'UPCOMING_RENT', OWNER_TENANT)
    .find(d => d.channel === 'SMS');
  assert.equal(pausedSms.reason_code, 'TENANT_REMINDERS_PAUSED');

  const resumed = pausedFixture(OWNER_TENANT, { sms_opt_out: 'True' });
  const after = preview(resumed, '2026-11-25');
  const resumedSms = decisionsFor(after, 'UPCOMING_RENT', OWNER_TENANT)
    .find(d => d.channel === 'SMS');
  assert.equal(resumedSms.reason_code, 'SMS_NO_CONSENT_OPTOUT_OR_NUMBER',
    'the independent opt-out still applies after resumption');
});

test('a plain preview never writes an expired pause', () => {
  const ss = new MockSpreadsheet('INC-13 preview read-only');
  const rt = createRuntime({ ss });
  const data = JSON.parse(JSON.stringify(FIXTURE));
  const tenant = data.Tenants.find(t => t.tenant_id === OWNER_TENANT);
  tenant.reminders_paused = 'True';
  tenant.reminders_paused_reason = 'Expired pause';
  tenant.reminders_paused_until = '2026-01-01';
  for (const tab of FIXTURE_TABS) { populateSheet(rt.context, ss, tab, data[tab]); }
  const tenantSheet = ss.getSheetByName('Tenants');
  const writesBefore = tenantSheet.writeCount;
  const tenantsBefore = rt.context.getRows_('Tenants').length;
  const auditBefore = rt.context.getRows_('AuditLog').length;

  const result = rt.context.buildNotificationPreviewFromWorkbook_('2026-11-25', {}, false);
  assert.equal(result.success, true, JSON.stringify(result.errors));
  assert.equal(tenantSheet.writeCount, writesBefore, 'no tenant write');
  assert.equal(rt.context.getRows_('Tenants').length, tenantsBefore);
  assert.equal(rt.context.getRows_('AuditLog').length, auditBefore, 'no resume audit from a preview');
  assert.equal(rt.context.getRows_('Tenants')
    .find(t => t.tenant_id === OWNER_TENANT).reminders_paused, 'True',
  'the derived expiry does not mutate the stored row');
});

test('an unrelated tenant remains eligible while one tenant is paused', () => {
  const data = pausedFixture(OWNER_TENANT, { reminders_paused: 'True' });
  const result = preview(data, '2026-11-25');
  const paused = decisionsFor(result, 'UPCOMING_RENT', OWNER_TENANT);
  const other = decisionsFor(result, 'UPCOMING_RENT', 'T-002');
  assert.ok(paused.every(d => d.reason_code === 'TENANT_REMINDERS_PAUSED'));
  assert.ok(other.every(d => d.reason_code !== 'TENANT_REMINDERS_PAUSED'));
});

test('a resume date pauses before the date and resumes on the date with no catch-up', () => {
  const data = pausedFixture(OWNER_TENANT, {
    reminders_paused: 'True', reminders_paused_reason: 'Temporary', reminders_paused_until: '2026-12-01',
  });
  const before = preview(data, '2026-11-25');
  assert.equal(decisionsFor(before, 'UPCOMING_RENT', OWNER_TENANT)[0].reason_code,
    'TENANT_REMINDERS_PAUSED');

  const onDate = preview(data, '2026-12-01');
  assert.equal(onDate.success, true);
  const state = PURE.tenantReminderPauseState_(
    data.Tenants.find(t => t.tenant_id === OWNER_TENANT), '2026-12-01');
  assert.equal(state.paused, false);
  assert.equal(state.automatic_expiry, true);

  const after = preview(data, '2026-12-06');
  assert.ok(decisionsFor(after, 'OVERDUE_RENT', OWNER_TENANT)
    .every(d => d.reason_code !== 'TENANT_REMINDERS_PAUSED'));
});

test('an indefinite pause has no automatic expiry', () => {
  const state = PURE.tenantReminderPauseState_({
    reminders_paused: 'True', reminders_paused_reason: 'Indefinite',
  }, '2030-01-01');
  assert.equal(state.paused, true);
  assert.equal(state.automatic_expiry, false);
});

test('a malformed resume date fails closed as an indefinite pause', () => {
  const state = PURE.tenantReminderPauseState_({
    reminders_paused: 'True', reminders_paused_until: 'not-a-date',
  }, '2030-01-01');
  assert.equal(state.paused, true);
  assert.equal(state.invalid_until, true);
});

test('pause and resume are audited, idempotent and preserve consent', () => {
  const ss = new MockSpreadsheet('INC-13 pause');
  const rt = createRuntime({ ss });
  populateSheet(rt.context, ss, 'Properties', [{
    property_id: 'PROP-WR-01', property_label: 'Demo', address_1: '1 Fictional Way',
    city: 'Warner Robins', state: 'GA', zip: '31088', time_zone: 'America/New_York',
    owner_id: 'OWN-001', location_is_fictional: 'True', unit: '', active: 'True', updated_at: 'x',
  }]);
  populateSheet(rt.context, ss, 'Tenants', [{
    tenant_id: 'T-001', name: 'Tenant One', first_name: 'Tenant', last_name: 'One',
    property: 'Demo', property_id: 'PROP-WR-01', unit: '1', email: 'one@rent-fixture.test',
    phone_e164: '+14785550101', city: '', state: '', zip: '', active: 'True',
    email_allowed: 'True', sms_consent: 'True', sms_opt_out: 'False',
    preferred_channel: 'BOTH', occupancy: 'OCCUPIED', reminders_paused: 'False',
    reminders_paused_reason: '', reminders_paused_until: '', updated_at: 'old',
  }]);
  populateSheet(rt.context, ss, 'AuditLog', []);

  const paused = rt.context.pauseTenantReminders_({
    tenant_id: 'T-001', reason: 'Travel hold',
  });
  assert.equal(paused.success, true, JSON.stringify(paused.errors));
  let row = rt.context.getRows_('Tenants')[0];
  assert.equal(row.reminders_paused, 'True');
  assert.equal(row.reminders_paused_reason, 'Travel hold');
  assert.equal(row.sms_consent, 'True', 'pause never changes consent');

  const audits = rt.context.getRows_('AuditLog').filter(r => r.entity_type !== 'OPERATION');
  assert.equal(audits.filter(r => r.action === 'TENANT_REMINDERS_PAUSED').length, 1);

  const again = rt.context.pauseTenantReminders_({ tenant_id: 'T-001', reason: 'Travel hold' });
  assert.equal(again.unchanged, true);
  assert.equal(rt.context.getRows_('AuditLog')
    .filter(r => r.action === 'TENANT_REMINDERS_PAUSED').length, 1, 'no duplicate pause event');

  const resumed = rt.context.resumeTenantReminders_('T-001', 'Back home');
  assert.equal(resumed.success, true);
  row = rt.context.getRows_('Tenants')[0];
  assert.equal(row.reminders_paused, 'False');
  assert.equal(row.reminders_paused_reason, '');
  assert.equal(row.reminders_paused_until, '');
  assert.equal(row.sms_consent, 'True');
  assert.equal(rt.context.getRows_('AuditLog')
    .filter(r => r.action === 'TENANT_REMINDERS_RESUMED').length, 1);
});

test('migration writes header and rows atomically; a failed write leaves the legacy tab intact', () => {
  const ss = new MockSpreadsheet('INC-13 migration atomic');
  const rt = createRuntime({ ss });
  const sheet = ss.insertSheet('Tenants');
  const legacyCols = rt.context.getAllTabColumns_('Tenants')
    .filter(c => c.indexOf('reminders_paused') !== 0);
  sheet.setValuesAt(1, 1, [legacyCols]);
  sheet.setValuesAt(2, 1, [[
    'T-001', 'Legacy', 'Legacy', '', 'Demo', 'PROP-WR-01', '1', 'legacy@rent-fixture.test',
    '', '', '', '', 'True', 'True', 'False', 'False', 'BOTH', 'OCCUPIED', 'old',
  ]]);
  sheet.writeCount = 0;
  sheet.failAt = 1;

  assert.throws(() => rt.context.migrateTenantsTabUnderLock_());
  const headerAfterFailure = rt.context.getRowValues_(sheet, 1);
  assert.equal(headerAfterFailure.includes('reminders_paused'), false,
    'the header is not advanced without its rows');
  assert.equal(rt.context.getRowValues_(sheet, 2)[1], 'Legacy');

  sheet.failAt = 0;
  const result = rt.context.migrateTenantsTabUnderLock_();
  assert.equal(result.migrated, true);
  assert.ok(rt.context.getRowValues_(sheet, 1).includes('reminders_paused'));
  assert.equal(rt.context.getRows_('Tenants')[0].name, 'Legacy');
});

test('a generic tenant save cannot clear a pause even when pause fields are submitted', () => {
  const ss = new MockSpreadsheet('INC-13 preserve');
  const rt = createRuntime({ ss });
  populateSheet(rt.context, ss, 'Properties', [{
    property_id: 'PROP-WR-01', property_label: 'Demo', address_1: '1 Way', city: 'X',
    state: 'GA', zip: '1', time_zone: 'America/New_York', owner_id: 'OWN-001',
    location_is_fictional: 'True', unit: '', active: 'True', updated_at: 'x',
  }]);
  populateSheet(rt.context, ss, 'Tenants', [{
    tenant_id: 'T-001', name: 'Tenant One', first_name: 'Tenant', last_name: 'One',
    property: 'Demo', property_id: 'PROP-WR-01', unit: '1', email: 'one@rent-fixture.test',
    phone_e164: '', city: '', state: '', zip: '', active: 'True', email_allowed: 'True',
    sms_consent: 'False', sms_opt_out: 'False', preferred_channel: 'BOTH',
    occupancy: 'OCCUPIED', reminders_paused: 'True',
    reminders_paused_reason: 'Retained', reminders_paused_until: '2027-01-15', updated_at: 'old',
  }]);
  populateSheet(rt.context, ss, 'AuditLog', []);

  const result = rt.context.saveTenant_({
    tenant_id: 'T-001', name: 'Tenant One', property_id: 'PROP-WR-01', unit: '1',
    email: 'one@rent-fixture.test', active: 'True', email_allowed: 'True',
    preferred_channel: 'BOTH', occupancy: 'OCCUPIED',
    reminders_paused: 'False', reminders_paused_reason: 'SUBMITTED',
    reminders_paused_until: '2099-01-01',
  });
  assert.equal(result.success, true, JSON.stringify(result.errors));
  const row = rt.context.getRows_('Tenants')[0];
  assert.equal(row.reminders_paused, 'True');
  assert.equal(row.reminders_paused_reason, 'Retained');
  assert.equal(row.reminders_paused_until, '2027-01-15');
});

test('migration adds the pause columns and backfills legacy rows as not paused', () => {
  const ss = new MockSpreadsheet('INC-13 migrate');
  const rt = createRuntime({ ss });
  const sheet = ss.insertSheet('Tenants');
  const legacyCols = rt.context.getAllTabColumns_('Tenants')
    .filter(c => c.indexOf('reminders_paused') !== 0);
  sheet.setValuesAt(1, 1, [legacyCols]);
  sheet.setValuesAt(2, 1, [[
    'T-001', 'Legacy', 'Legacy', '', 'Demo', 'PROP-WR-01', '1', 'legacy@rent-fixture.test',
    '', '', '', '', 'True', 'True', 'False', 'False', 'BOTH', 'OCCUPIED', 'old',
  ]]);
  sheet.writeCount = 0;

  const result = rt.context.migrateTenantsTabUnderLock_();
  assert.equal(result.migrated, true);
  assert.ok(result.addedColumns.includes('reminders_paused'));
  const row = rt.context.getRows_('Tenants')[0];
  assert.equal(row.reminders_paused, 'False');
  assert.equal(row.name, 'Legacy');
});

test('effective automatic resumption persists the state and records once per pause window', () => {
  const ss = new MockSpreadsheet('INC-13 resume');
  const rt = createRuntime({ ss });
  populateSheet(rt.context, ss, 'Tenants', [{
    tenant_id: 'T-001', name: 'One', property_id: 'PROP-WR-01', active: 'True',
    reminders_paused: 'True', reminders_paused_reason: 'Temporary',
    reminders_paused_until: '2026-12-31', updated_at: 'old',
  }]);
  populateSheet(rt.context, ss, 'AuditLog', []);

  const first = rt.context.withLock_(() => rt.context.recordExpiredPauseResumptionsUnderLock_('2027-01-02'));
  assert.equal(first.recorded, 1);
  let row = rt.context.getRows_('Tenants')[0];
  assert.equal(row.reminders_paused, 'False', 'the resumed state is persisted');
  assert.equal(row.reminders_paused_reason, '');
  assert.equal(row.reminders_paused_until, '');

  const second = rt.context.withLock_(() => rt.context.recordExpiredPauseResumptionsUnderLock_('2027-01-03'));
  assert.equal(second.recorded, 0);
  assert.equal(rt.context.getRows_('AuditLog')
    .filter(r => r.action === 'TENANT_REMINDERS_RESUMED').length, 1);

  // Re-pausing for the same resume date is a new pause window and must produce
  // a new resumption audit (no substring-based deduplication).
  const pausedAgain = rt.context.pauseTenantReminders_({
    tenant_id: 'T-001', reason: 'Again', until: '2099-12-31',
  });
  assert.equal(pausedAgain.success, true, JSON.stringify(pausedAgain.errors));
  const third = rt.context.withLock_(() => rt.context.recordExpiredPauseResumptionsUnderLock_('2100-01-02'));
  assert.equal(third.recorded, 1);
  assert.equal(rt.context.getRows_('AuditLog')
    .filter(r => r.action === 'TENANT_REMINDERS_RESUMED').length, 2);
});

test('public pause/resume RPCs exist, delegate and are owner-gated', () => {
  const ss = new MockSpreadsheet('INC-13 public pause');
  const rt = createRuntime({ ss });
  populateSheet(rt.context, ss, 'Tenants', [{
    tenant_id: 'T-001', name: 'One', property_id: 'PROP-WR-01', active: 'True',
    sms_consent: 'True', updated_at: 'old',
  }]);
  populateSheet(rt.context, ss, 'AuditLog', []);

  assert.equal(typeof rt.context.pauseTenantReminders, 'function');
  assert.equal(typeof rt.context.resumeTenantReminders, 'function');
  const paused = rt.context.pauseTenantReminders({ tenant_id: 'T-001', reason: 'Public path' });
  assert.equal(paused.success, true, JSON.stringify(paused.errors));
  const resumed = rt.context.resumeTenantReminders('T-001', 'Public resume');
  assert.equal(resumed.success, true, JSON.stringify(resumed.errors));
  assert.equal(rt.context.getRows_('Tenants')[0].sms_consent, 'True');
});

test('a failed pause write is classified NOT_APPLIED and never gets a pause audit', () => {
  const ss = new MockSpreadsheet('INC-13 pause failure');
  const rt = createRuntime({ ss });
  populateSheet(rt.context, ss, 'Tenants', [{
    tenant_id: 'T-001', name: 'One', property_id: 'PROP-WR-01', active: 'True',
    reminders_paused: 'False', reminders_paused_reason: '', reminders_paused_until: '',
    updated_at: 'old',
  }]);
  populateSheet(rt.context, ss, 'AuditLog', []);
  const sheet = ss.getSheetByName('Tenants');
  sheet.writeCount = 0;
  sheet.failAt = 1;

  assert.throws(() => rt.context.pauseTenantReminders_({ tenant_id: 'T-001', reason: 'x' }));
  const report = rt.context.getOperationRecoveryReport_();
  assert.equal(report.unresolved_count, 1);
  assert.equal(report.operations[0].status, 'NOT_APPLIED',
    'a pause-only digest change is detectable');

  const reconciled = rt.context.reconcileOperation_(report.operations[0].operation_id, {});
  assert.equal(reconciled.success, true);
  assert.equal(reconciled.outcome, 'MARKED_NOT_APPLIED');
  const audits = rt.context.getRows_('AuditLog');
  assert.equal(audits.filter(r => r.action === 'TENANT_REMINDERS_PAUSED').length, 0,
    'no fabricated pause audit');
  assert.equal(rt.context.getRows_('Tenants')[0].reminders_paused, 'False');
});

test('evidence reconciliation cannot close a completed change with a missing audit', () => {
  const ss = new MockSpreadsheet('INC-13 audit pending');
  const rt = createRuntime({ ss });
  populateSheet(rt.context, ss, 'Properties', [{
    property_id: 'PROP-WR-01', property_label: 'Demo', address_1: '1 Way', city: 'X',
    state: 'GA', zip: '1', time_zone: 'America/New_York', owner_id: 'OWN-001',
    location_is_fictional: 'True', unit: '', active: 'True', updated_at: 'x',
  }]);
  populateSheet(rt.context, ss, 'Tenants', [{
    tenant_id: 'T-001', name: 'One', first_name: 'One', last_name: '',
    property: 'Demo', property_id: 'PROP-WR-01', unit: '1',
    email: 'one@rent-fixture.test', phone_e164: '', city: '', state: '', zip: '',
    active: 'True', email_allowed: 'True', sms_consent: 'False', sms_opt_out: 'False',
    preferred_channel: 'EMAIL', occupancy: 'OCCUPIED', reminders_paused: 'False',
    reminders_paused_reason: '', reminders_paused_until: '', updated_at: 'old',
  }]);
  populateSheet(rt.context, ss, 'AuditLog', []);
  const auditSheet = ss.getSheetByName('AuditLog');
  auditSheet.writeCount = 0;
  auditSheet.failAt = 2;

  const saved = rt.context.saveTenant_({
    tenant_id: 'T-001', name: 'Renamed', property_id: 'PROP-WR-01', unit: '1',
    email: 'one@rent-fixture.test', active: 'True', email_allowed: 'True',
    preferred_channel: 'EMAIL', occupancy: 'OCCUPIED',
  });
  assert.equal(saved.success, false);
  assert.ok(saved.operation_id);

  const refused = rt.context.reconcileOperationByEvidence_(saved.operation_id, {
    confirmed: true, evidence_ref: 'checked', reason: 'verified',
  });
  assert.equal(refused.success, false);
  assert.match(refused.errors.join(' '), /audit is missing/);

  const completed = rt.context.reconcileOperation_(saved.operation_id, {});
  assert.equal(completed.success, true);
  assert.equal(completed.outcome, 'AUDIT_COMPLETED');
  assert.ok(rt.context.getRows_('AuditLog').some(r => r.action === 'TENANT_UPDATED'));
});

test('pause and resume mutations are rejectable when not owner', () => {
  const rt = createRuntime({ active: 'intruder@example.test', effective: 'intruder@example.test' });
  assert.throws(() => rt.context.pauseTenantReminders_({ tenant_id: 'T-001', reason: 'x' }));
  assert.throws(() => rt.context.resumeTenantReminders_('T-001', 'x'));
});

// =====================================================================
// C. Unresolved operations suppress affected notifications
// =====================================================================

function operationRow(action, id, payload) {
  return {
    audit_id: 'AUD-' + action + '-' + id,
    at: '2026-12-01T09:00:00-05:00',
    actor: 'owner@foundation.test',
    action: action,
    entity_type: 'OPERATION',
    entity_id: id,
    reason: '',
    before_redacted: '',
    after_redacted: typeof payload === 'string' ? payload : JSON.stringify(payload),
  };
}

function withOperations(data, rows) {
  const copy = JSON.parse(JSON.stringify(data));
  copy.AuditLog = (copy.AuditLog || []).concat(rows);
  return copy;
}

test('an unresolved tenant operation suppresses only the affected tenant', () => {
  const started = operationRow('OPERATION_STARTED', 'OP-00001', {
    action: 'TENANT_SAVE', writes: [{ tab: 'Tenants', key: 'tenant_id', id: OWNER_TENANT }],
  });
  const result = preview(withOperations(FIXTURE, [started]), '2026-11-25');
  const affected = decisionsFor(result, 'UPCOMING_RENT', OWNER_TENANT);
  const unaffected = decisionsFor(result, 'UPCOMING_RENT', 'T-002');
  assert.ok(affected.every(d => d.reason_code === 'UNRESOLVED_FINANCIAL_OPERATION'));
  assert.ok(unaffected.every(d => d.reason_code !== 'UNRESOLVED_FINANCIAL_OPERATION'));
});

test('an unresolved lease operation is mapped to its tenant', () => {
  const leaseId = FIXTURE.Leases.find(l => l.tenant_id === 'T-002' && l.status === 'ACTIVE').lease_id;
  const started = operationRow('OPERATION_STARTED', 'OP-00002', {
    action: 'LEASE_SAVE', writes: [{ tab: 'Leases', key: 'lease_id', id: leaseId }],
  });
  const result = preview(withOperations(FIXTURE, [started]), '2026-11-25');
  assert.ok(decisionsFor(result, 'UPCOMING_RENT', 'T-002')
    .every(d => d.reason_code === 'UNRESOLVED_FINANCIAL_OPERATION'));
  assert.ok(decisionsFor(result, 'UPCOMING_RENT', OWNER_TENANT)
    .every(d => d.reason_code !== 'UNRESOLVED_FINANCIAL_OPERATION'));
});

test('an operation whose scope cannot be established fails closed for the whole run', () => {
  const unreadable = operationRow('OPERATION_STARTED', 'OP-00003', 'not-json');
  const result = preview(withOperations(FIXTURE, [unreadable]), '2026-11-25');
  const decisions = result.workflows.UPCOMING_RENT.decisions;
  assert.ok(decisions.every(d => d.decision !== 'SEND_IN_DRY_RUN'),
    'nothing is sendable when the affected scope is unknown');
  assert.ok(decisions.some(d => d.reason_code === 'UNRESOLVED_OPERATION_SCOPE_UNKNOWN'));
});

test('an unresolved import replacement of business tabs fails closed', () => {
  const started = operationRow('OPERATION_STARTED', 'OP-00004', {
    action: 'IMPORT_EXECUTE', writes: [{ tab: 'Tenants', kind: 'replace', count: 1 }],
  });
  const result = preview(withOperations(FIXTURE, [started]), '2026-11-25');
  const decisions = result.workflows.UPCOMING_RENT.decisions;
  assert.ok(decisions.every(d => d.decision !== 'SEND_IN_DRY_RUN'));
  assert.ok(decisions.some(d => d.reason_code === 'UNRESOLVED_OPERATION_SCOPE_UNKNOWN'));
});

test('a committed operation does not suppress notifications', () => {
  const id = 'OP-00005';
  const started = operationRow('OPERATION_STARTED', id, {
    action: 'TENANT_SAVE', writes: [{ tab: 'Tenants', key: 'tenant_id', id: OWNER_TENANT }],
  });
  const committed = operationRow('OPERATION_COMMITTED', id, { operation_id: id });
  const result = preview(withOperations(FIXTURE, [started, committed]), '2026-11-25');
  assert.ok(decisionsFor(result, 'UPCOMING_RENT', OWNER_TENANT)
    .every(d => d.reason_code !== 'UNRESOLVED_FINANCIAL_OPERATION'));
});

test('acknowledgement alone does not restore eligibility; evidence reconciliation does', () => {
  const id = 'OP-00006';
  const started = operationRow('OPERATION_STARTED', id, {
    action: 'TENANT_SAVE', writes: [{ tab: 'Tenants', key: 'tenant_id', id: OWNER_TENANT }],
  });
  const acknowledged = operationRow('OPERATION_RECOVERED', id, {
    operation_id: id, outcome: 'ACKNOWLEDGED_PARTIAL',
  });
  const stillBlocked = preview(withOperations(FIXTURE, [started, acknowledged]), '2026-11-25');
  assert.ok(decisionsFor(stillBlocked, 'UPCOMING_RENT', OWNER_TENANT)
    .every(d => d.reason_code === 'UNRESOLVED_FINANCIAL_OPERATION'));

  const reconciled = operationRow('OPERATION_RECONCILED', id, {
    operation_id: id, outcome: 'RECONCILED_WITH_EVIDENCE', evidence_ref: 'receipt-1',
  });
  const cleared = preview(withOperations(FIXTURE, [started, acknowledged, reconciled]), '2026-11-25');
  assert.ok(decisionsFor(cleared, 'UPCOMING_RENT', OWNER_TENANT)
    .every(d => d.reason_code !== 'UNRESOLVED_FINANCIAL_OPERATION'));
});

test('trustworthy recovery outcomes stop suppression', () => {
  const id = 'OP-00007';
  const started = operationRow('OPERATION_STARTED', id, {
    action: 'TENANT_SAVE', writes: [{ tab: 'Tenants', key: 'tenant_id', id: OWNER_TENANT }],
  });
  for (const outcome of ['AUDIT_COMPLETED', 'AUDIT_ALREADY_PRESENT', 'MARKED_NOT_APPLIED']) {
    const recovered = operationRow('OPERATION_RECOVERED', id, { operation_id: id, outcome });
    const result = preview(withOperations(FIXTURE, [started, recovered]), '2026-11-25');
    assert.ok(decisionsFor(result, 'UPCOMING_RENT', OWNER_TENANT)
      .every(d => d.reason_code !== 'UNRESOLVED_FINANCIAL_OPERATION'), outcome);
  }
});

function splitSaveSetup(label) {
  const ss = new MockSpreadsheet(label);
  const rt = createRuntime({ ss });
  populateSheet(rt.context, ss, 'Properties', [{
    property_id: 'PROP-WR-01', property_label: 'Demo', address_1: '1 Way', city: 'X',
    state: 'GA', zip: '1', time_zone: 'America/New_York', owner_id: 'OWN-001',
    location_is_fictional: 'True', unit: '', active: 'True', updated_at: 'x',
  }]);
  populateSheet(rt.context, ss, 'Tenants', [{
    tenant_id: 'T-001', name: 'Tenant One', first_name: 'Tenant', last_name: 'One',
    property: 'Demo', property_id: 'PROP-WR-01', unit: 'Unit-1',
    email: 'tenant.one@rent-fixture.test', phone_e164: '+14785550101', city: '', state: '', zip: '',
    active: 'True', email_allowed: 'True', sms_consent: 'False', sms_opt_out: 'False',
    preferred_channel: 'BOTH', occupancy: 'OCCUPIED', reminders_paused: 'False',
    reminders_paused_reason: '', reminders_paused_until: '', updated_at: 'old',
  }]);
  populateSheet(rt.context, ss, 'Leases', [{
    lease_id: 'L-001', tenant_id: 'T-001', start_date: '2026-01-01',
    end_date: '2027-12-31', rent_cents: '150000', tenant_rent_cents: '150000',
    due_day: '1', status: 'ACTIVE', renewal_status: 'PENDING',
    superseded_by_lease_id: '', late_fee_policy_id: '', late_fee_cents: '0',
    updated_at: 'lease-old',
  }]);
  populateSheet(rt.context, ss, 'AuditLog', []);
  const leaseSheet = ss.getSheetByName('Leases');
  leaseSheet.writeCount = 0;
  leaseSheet.failAt = 1; // Tenants lands, Leases does not

  const payload = {
    tenant_id: 'T-001', name: 'Tenant One', property_id: 'PROP-WR-01', unit: 'Unit-2',
    email: 'tenant.one@rent-fixture.test', phone_e164: '+14785550101',
    city: '', state: '', zip: '', active: 'True', email_allowed: 'True',
    preferred_channel: 'BOTH', occupancy: 'OCCUPIED',
    rent_cents: '180000', tenant_rent_cents: '45000',
  };
  const failed = rt.context.saveTenant_(payload);
  assert.equal(failed.success, false);
  assert.equal(failed.partial, true);
  leaseSheet.writeCount = 0;
  leaseSheet.failAt = 0;
  return { ss, rt, payload, operationId: failed.operation_id };
}

test('a split operation stays blocking after acknowledgement; completing it enables safe recovery', () => {
  const { rt, payload, operationId } = splitSaveSetup('INC-13 split recovery');

  const report = rt.context.getOperationRecoveryReport_();
  assert.equal(report.blocking_count, 1);
  assert.equal(report.blocking_operations[0].status, 'PARTIAL');
  assert.equal(report.blocking_operations[0].split, true,
    'the whole operation is one consistency group and it is split');
  assert.equal(report.blocking_operations[0].consistency_groups[0].state, 'SPLIT');

  const refused = rt.context.reconcileOperationByEvidence_(operationId, {
    confirmed: true, evidence_ref: 'verified workbook check', reason: 'reviewed partial save',
  });
  assert.equal(refused.success, false);
  assert.match(refused.errors.join(' '), /split between saved and unsaved records/);
  assert.equal(rt.context.getOperationRecoveryReport_().blocking_count, 1,
    'a refused evidence reconciliation leaves the operation suppressed');

  const acknowledged = rt.context.reconcileOperation_(operationId, {
    acknowledge: true, reason: 'owner reviewed the split save',
  });
  assert.equal(acknowledged.success, true);
  assert.equal(acknowledged.outcome, 'ACKNOWLEDGED_PARTIAL');
  assert.equal(rt.context.getOperationRecoveryReport_().blocking_count, 1,
    'acknowledgement never restores eligibility');

  // A refused reconciliation leaves the affected tenant's preview suppressed.
  const started = rt.context.getRows_('AuditLog')
    .find(row => row.action === 'OPERATION_STARTED' && row.entity_id === operationId);
  const previewData = JSON.parse(JSON.stringify(FIXTURE));
  previewData.AuditLog = (previewData.AuditLog || []).concat([started]);
  const suppressed = plain(rt.context.buildNotificationPreview_(previewData, '2026-11-25', {
    timeZone: 'America/New_York', nowIso: '2026-11-25T08:30:00-05:00',
  }));
  assert.ok(decisionsFor(suppressed, 'UPCOMING_RENT', 'T-001')
    .every(d => d.reason_code === 'UNRESOLVED_FINANCIAL_OPERATION'));

  // Complete the missing lease write through the normal action. The original
  // failed marker makes the old operation FAILED_REVIEW, so the evidence path
  // (which validates relationships and financial invariants) is the safe close.
  const retry = rt.context.saveTenant_(payload);
  assert.equal(retry.success, true, JSON.stringify(retry.errors));
  const completedClass = rt.context.getOperationRecoveryReport_().blocking_operations[0];
  assert.equal(completedClass.status, 'FAILED_REVIEW');
  assert.equal(completedClass.split, false);

  const resolved = rt.context.reconcileOperationByEvidence_(operationId, {
    confirmed: true, evidence_ref: 'lease write completed', reason: 'verified completed save',
  });
  assert.equal(resolved.success, true, JSON.stringify(resolved.errors));
  assert.equal(resolved.classification, 'FAILED_REVIEW');
  assert.equal(resolved.audits_added, 1,
    'the landed tenant write gets its missing business audit');
  assert.ok(resolved.consistency.checked.indexOf('lease_tenant_refs') !== -1);
  assert.equal(rt.context.getOperationRecoveryReport_().blocking_count, 0);
  const recoveredAudits = rt.context.getRows_('AuditLog');
  assert.equal(recoveredAudits.filter(row => row.action === 'TENANT_UPDATED').length, 1,
    'the tenant update is no longer a lost Ledger event');
  assert.equal(recoveredAudits.filter(row => row.action === 'LEASE_UPDATED').length, 1,
    'the retry audit is not duplicated');

  const reconciledRows = rt.context.getRows_('AuditLog')
    .filter(row => row.action === 'OPERATION_RECONCILED');
  assert.equal(reconciledRows.length, 1);
  assert.ok(reconciledRows[0].after_redacted.includes('"state":"PRESENT"'));
  assert.ok(reconciledRows[0].after_redacted.includes('"consistency"'),
    'the validation checks are recorded with the reconciliation evidence');
});

test('a silently interrupted split can be acknowledged, completed and safely reconciled', () => {
  const { rt, payload, operationId } = splitSaveSetup('INC-13 silent acknowledgement');
  // Simulate the process dying before the failure marker could be appended.
  const withoutFailure = rt.context.getRows_('AuditLog')
    .filter(row => row.action !== 'OPERATION_FAILED');
  rt.context.setRows_('AuditLog', withoutFailure);
  assert.equal(rt.context.getOperationRecoveryReport_().blocking_operations[0].status, 'PARTIAL');

  const acknowledged = rt.context.reconcileOperation_(operationId, {
    acknowledge: true, reason: 'owner reviewed the silent split',
  });
  assert.equal(acknowledged.success, true);
  assert.equal(rt.context.getOperationRecoveryReport_().blocking_count, 1);

  const retry = rt.context.saveTenant_(payload);
  assert.equal(retry.success, true, JSON.stringify(retry.errors));
  const classified = rt.context.getOperationRecoveryReport_().blocking_operations[0];
  assert.equal(classified.status, 'COMPLETE_AUDIT_PENDING');
  assert.equal(classified.split, false);

  const resolved = rt.context.reconcileOperation_(operationId, {});
  assert.equal(resolved.success, true, JSON.stringify(resolved.errors));
  assert.equal(resolved.outcome, 'AUDIT_COMPLETED');
  assert.equal(rt.context.getOperationRecoveryReport_().blocking_count, 0,
    'the acknowledged operation can still be safely completed');
});

test('undoing a split operation through the normal action enables safe recovery', () => {
  const { rt } = splitSaveSetup('INC-13 split undo');
  const operationId = rt.context.getOperationRecoveryReport_().blocking_operations[0].operation_id;

  const refused = rt.context.reconcileOperationByEvidence_(operationId, {
    confirmed: true, evidence_ref: 'checked', reason: 'split',
  });
  assert.equal(refused.success, false);

  // Restore the tenant row to its exact before-state through the normal action.
  const undo = rt.context.saveTenant_({
    tenant_id: 'T-001', name: 'Tenant One', property_id: 'PROP-WR-01', unit: 'Unit-1',
    email: 'tenant.one@rent-fixture.test', phone_e164: '+14785550101',
    city: '', state: '', zip: '', active: 'True', email_allowed: 'True',
    preferred_channel: 'BOTH', occupancy: 'OCCUPIED',
    rent_cents: '150000', tenant_rent_cents: '150000',
  });
  assert.equal(undo.success, true, JSON.stringify(undo.errors));

  const classified = rt.context.getOperationRecoveryReport_().blocking_operations[0];
  assert.equal(classified.status, 'NOT_APPLIED');
  const resolved = rt.context.reconcileOperation_(operationId, {});
  assert.equal(resolved.success, true, JSON.stringify(resolved.errors));
  assert.equal(resolved.outcome, 'MARKED_NOT_APPLIED');
  assert.equal(rt.context.getOperationRecoveryReport_().blocking_count, 0);
  const pauseAudits = rt.context.getRows_('AuditLog')
    .filter(row => ['TENANT_UPDATED', 'LEASE_UPDATED'].indexOf(row.action) !== -1);
  assert.equal(pauseAudits.filter(row => row.reason.indexOf('[op ' + operationId + ']') !== -1).length, 0,
    'recovery does not fabricate a business audit for the undone operation');
});

test('an import split across tabs refuses evidence until the missing replacement completes', () => {
  const ss = new MockSpreadsheet('INC-13 import split');
  const rt = createRuntime({ ss });
  populateSheet(rt.context, ss, 'Properties', [{
    property_id: 'PROP-01', property_label: 'Demo', address_1: '1 Way', city: 'X',
    state: 'GA', zip: '1', time_zone: 'America/New_York', owner_id: 'OWN-001',
    location_is_fictional: 'True', unit: '', active: 'True', updated_at: 'x',
  }]);
  populateSheet(rt.context, ss, 'Tenants', [{
    tenant_id: 'T-001', name: 'One', first_name: 'One', last_name: '',
    property: 'Demo', property_id: 'PROP-01', unit: '1',
    email: 'one@rent-fixture.test', phone_e164: '', city: '', state: '', zip: '',
    active: 'True', email_allowed: 'True', sms_consent: 'False', sms_opt_out: 'False',
    preferred_channel: 'EMAIL', occupancy: 'OCCUPIED', reminders_paused: 'False',
    reminders_paused_reason: '', reminders_paused_until: '', updated_at: 'old',
  }]);
  populateSheet(rt.context, ss, 'Leases', [{
    lease_id: 'L-001', tenant_id: 'T-001', start_date: '2026-01-01', end_date: '2027-12-31',
    rent_cents: '150000', tenant_rent_cents: '150000', due_day: '1', status: 'ACTIVE',
    renewal_status: 'PENDING', superseded_by_lease_id: '', late_fee_policy_id: '',
    late_fee_cents: '0', updated_at: 'old',
  }]);

  const currentTenants = rt.context.getRows_('Tenants');
  const currentLeases = rt.context.getRows_('Leases');
  const afterTenants = currentTenants.map(row => ({ ...row, name: 'One Updated' }));
  const afterLeases = currentLeases.map(row => ({ ...row, rent_cents: '160000' }));
  const intent = {
    action: 'IMPORT_EXECUTE',
    audit: [],
    writes: [
      {
        tab: 'Tenants', kind: 'replace', count: afterTenants.length,
        before_digest: rt.context.operationTabDigest_('Tenants', currentTenants),
        after_digest: rt.context.operationTabWriteDigest_('Tenants', afterTenants),
      },
      {
        tab: 'Leases', kind: 'replace', count: afterLeases.length,
        before_digest: rt.context.operationTabDigest_('Leases', currentLeases),
        after_digest: rt.context.operationTabWriteDigest_('Leases', afterLeases),
      },
    ],
  };

  // Tenants was replaced; Leases was not. This is a split operation.
  populateSheet(rt.context, ss, 'Tenants', afterTenants);
  populateSheet(rt.context, ss, 'AuditLog', []);
  rt.context.appendAuditEntriesUnderLock_([operationRow(
    'OPERATION_STARTED', 'OP-00020', intent
  )]);

  const report = rt.context.getOperationRecoveryReport_();
  assert.equal(report.blocking_operations[0].split, true);
  const refused = rt.context.reconcileOperationByEvidence_('OP-00020', {
    confirmed: true, evidence_ref: 'tabs compared', reason: 'looks consistent',
  });
  assert.equal(refused.success, false);
  assert.match(refused.errors.join(' '), /split between saved and unsaved records/);
  assert.equal(rt.context.getOperationRecoveryReport_().blocking_count, 1);

  // Complete the missing replacement through the normal import path (the same
  // whole-tab replacement), then the safe reconcile can finish the audit.
  populateSheet(rt.context, ss, 'Leases', afterLeases);
  const classified = rt.context.getOperationRecoveryReport_().blocking_operations[0];
  assert.equal(classified.status, 'COMPLETE_AUDIT_PENDING');
  assert.equal(classified.split, false);
  const resolved = rt.context.reconcileOperation_('OP-00020', {});
  assert.equal(resolved.success, true, JSON.stringify(resolved.errors));
  assert.equal(resolved.outcome, 'AUDIT_ALREADY_PRESENT');
  assert.equal(rt.context.getOperationRecoveryReport_().blocking_count, 0);
});

test('independent same-tab rows are still one consistency group and must converge', () => {
  const ss = new MockSpreadsheet('INC-13 bulk group');
  const rt = createRuntime({ ss });
  populateSheet(rt.context, ss, 'Properties', [{
    property_id: 'PROP-01', property_label: 'Demo', address_1: '1 Way', city: 'X',
    state: 'GA', zip: '1', time_zone: 'America/New_York', owner_id: 'OWN-001',
    location_is_fictional: 'True', unit: '', active: 'True', updated_at: 'x',
  }]);
  const base = {
    property: 'Demo', property_id: 'PROP-01', unit: '1',
    email_allowed: 'True', sms_consent: 'False', sms_opt_out: 'False',
    preferred_channel: 'EMAIL', occupancy: 'OCCUPIED', reminders_paused: 'False',
    reminders_paused_reason: '', reminders_paused_until: '', updated_at: 'old',
    email: '', phone_e164: '', city: '', state: '', zip: '', active: 'True',
  };
  populateSheet(rt.context, ss, 'Tenants', [
    { ...base, tenant_id: 'T-001', name: 'One', first_name: 'One', last_name: '' },
    { ...base, tenant_id: 'T-002', name: 'Two', first_name: 'Two', last_name: '' },
  ]);
  const before = rt.context.getRows_('Tenants');
  const after = before.map(row => ({
    ...row, name: row.name + ' Authorized',
  }));

  // T-001 landed; T-002 did not.
  populateSheet(rt.context, ss, 'Tenants', [after[0], before[1]]);
  populateSheet(rt.context, ss, 'AuditLog', []);
  rt.context.appendAuditEntriesUnderLock_([operationRow(
    'OPERATION_STARTED', 'OP-00021', {
      action: 'TENANT_SMS_AUTHORIZE_BULK',
      audit: [],
      writes: [0, 1].map(index => ({
        tab: 'Tenants', key: 'tenant_id', id: after[index].tenant_id, kind: 'update',
        before_digest: rt.context.operationRowDigest_('Tenants', before[index]),
        after_digest: rt.context.operationRowDigest_('Tenants', after[index]),
      })),
    }
  )]);

  const refused = rt.context.reconcileOperationByEvidence_('OP-00021', {
    confirmed: true, evidence_ref: 'bulk reviewed', reason: 'per-row states verified',
  });
  assert.equal(refused.success, false);
  assert.match(refused.errors.join(' '), /split between saved and unsaved records/,
    'same-tab rows are not independent groups');

  populateSheet(rt.context, ss, 'Tenants', after);
  const resolved = rt.context.reconcileOperation_('OP-00021', {});
  assert.equal(resolved.success, true, JSON.stringify(resolved.errors));
  assert.equal(rt.context.getOperationRecoveryReport_().blocking_count, 0);
});

test('a dependency header mismatch fails consistency validation', () => {
  const ss = new MockSpreadsheet('INC-13 header mismatch');
  const rt = createRuntime({ ss });
  populateSheet(rt.context, ss, 'Properties', [{
    property_id: 'PROP-01', property_label: 'Demo', address_1: '1 Way', city: 'X',
    state: 'GA', zip: '1', time_zone: 'America/New_York', owner_id: 'OWN-001',
    location_is_fictional: 'True', unit: '', active: 'True', updated_at: 'x',
  }]);
  populateSheet(rt.context, ss, 'Tenants', [{
    tenant_id: 'T-001', name: 'One', first_name: 'One', last_name: '',
    property: 'Demo', property_id: 'PROP-01', unit: '1',
    email: 'one@rent-fixture.test', phone_e164: '', city: '', state: '', zip: '',
    active: 'True', email_allowed: 'True', sms_consent: 'False', sms_opt_out: 'False',
    preferred_channel: 'EMAIL', occupancy: 'OCCUPIED', reminders_paused: 'False',
    reminders_paused_reason: '', reminders_paused_until: '', updated_at: 'old',
  }]);
  const leases = ss.insertSheet('Leases');
  leases.setValuesAt(1, 1, [['lease_id']]); // schema-incompatible header
  const tenant = rt.context.getRows_('Tenants')[0];
  populateSheet(rt.context, ss, 'AuditLog', []);
  rt.context.appendAuditEntriesUnderLock_([operationRow(
    'OPERATION_STARTED', 'OP-00026', {
      action: 'TENANT_SAVE', audit: [],
      writes: [{
        tab: 'Tenants', key: 'tenant_id', id: 'T-001', kind: 'update',
        after_digest: rt.context.operationRowDigest_('Tenants', tenant),
      }],
    }
  )]);

  const refused = rt.context.reconcileOperation_('OP-00026', {});
  assert.equal(refused.success, false);
  assert.match(refused.errors.join(' '), /Leases header does not match the current schema/);
  assert.equal(rt.context.getOperationRecoveryReport_().blocking_count, 1);
});

test('a recorded NOT_APPLIED failure cannot override a live split state', () => {
  const ss = new MockSpreadsheet('INC-13 failed not applied split');
  const rt = createRuntime({ ss });
  populateSheet(rt.context, ss, 'Properties', [{
    property_id: 'PROP-01', property_label: 'Demo', address_1: '1 Way', city: 'X',
    state: 'GA', zip: '1', time_zone: 'America/New_York', owner_id: 'OWN-001',
    location_is_fictional: 'True', unit: '', active: 'True', updated_at: 'x',
  }]);
  const base = {
    property: 'Demo', property_id: 'PROP-01', unit: '1',
    email_allowed: 'True', sms_consent: 'False', sms_opt_out: 'False',
    preferred_channel: 'EMAIL', occupancy: 'OCCUPIED', reminders_paused: 'False',
    reminders_paused_reason: '', reminders_paused_until: '', updated_at: 'old',
    email: '', phone_e164: '', city: '', state: '', zip: '', active: 'True',
  };
  populateSheet(rt.context, ss, 'Tenants', [
    { ...base, tenant_id: 'T-001', name: 'One', first_name: 'One', last_name: '' },
    { ...base, tenant_id: 'T-002', name: 'Two', first_name: 'Two', last_name: '' },
  ]);
  const before = rt.context.getRows_('Tenants');
  const after = before.map(row => ({ ...row, name: row.name + ' Changed' }));

  populateSheet(rt.context, ss, 'Tenants', [after[0], before[1]]);
  populateSheet(rt.context, ss, 'AuditLog', []);
  rt.context.appendAuditEntriesUnderLock_([
    operationRow('OPERATION_STARTED', 'OP-00025', {
      action: 'TENANT_SAVE', audit: [],
      writes: [0, 1].map(index => ({
        tab: 'Tenants', key: 'tenant_id', id: after[index].tenant_id, kind: 'update',
        before_digest: rt.context.operationRowDigest_('Tenants', before[index]),
        after_digest: rt.context.operationRowDigest_('Tenants', after[index]),
      })),
    }),
    operationRow('OPERATION_FAILED', 'OP-00025', {
      operation_id: 'OP-00025', classification: 'NOT_APPLIED',
    }),
  ]);

  const refused = rt.context.reconcileOperation_('OP-00025', {});
  assert.equal(refused.success, false);
  assert.match(refused.errors.join(' '), /split between saved and unsaved states/);
  assert.equal(rt.context.getOperationRecoveryReport_().blocking_count, 1);
  assert.equal(rt.context.getRows_('AuditLog')
    .filter(row => row.action === 'OPERATION_RECOVERED').length, 0);
});

test('relationship validation refuses reconciliation of a dangling reference', () => {
  const ss = new MockSpreadsheet('INC-13 relationship refusal');
  const rt = createRuntime({ ss });
  populateSheet(rt.context, ss, 'Properties', [{
    property_id: 'PROP-01', property_label: 'Demo', address_1: '1 Way', city: 'X',
    state: 'GA', zip: '1', time_zone: 'America/New_York', owner_id: 'OWN-001',
    location_is_fictional: 'True', unit: '', active: 'True', updated_at: 'x',
  }]);
  populateSheet(rt.context, ss, 'Tenants', [{
    tenant_id: 'T-001', name: 'One', first_name: 'One', last_name: '',
    property: 'Demo', property_id: 'PROP-01', unit: '1',
    email: 'one@rent-fixture.test', phone_e164: '', city: '', state: '', zip: '',
    active: 'True', email_allowed: 'True', sms_consent: 'False', sms_opt_out: 'False',
    preferred_channel: 'EMAIL', occupancy: 'OCCUPIED', reminders_paused: 'False',
    reminders_paused_reason: '', reminders_paused_until: '', updated_at: 'old',
  }]);
  const orphanLease = {
    lease_id: 'L-999', tenant_id: 'T-999', start_date: '2026-01-01', end_date: '2027-12-31',
    rent_cents: '100000', tenant_rent_cents: '100000', due_day: '1', status: 'ACTIVE',
    renewal_status: 'PENDING', superseded_by_lease_id: '', late_fee_policy_id: '',
    late_fee_cents: '0', updated_at: 'old',
  };
  populateSheet(rt.context, ss, 'Leases', [orphanLease]);
  populateSheet(rt.context, ss, 'AuditLog', []);
  rt.context.appendAuditEntriesUnderLock_([operationRow(
    'OPERATION_STARTED', 'OP-00022', {
      action: 'LEASE_SAVE', audit: [],
      writes: [{
        tab: 'Leases', key: 'lease_id', id: 'L-999', kind: 'create',
        after_digest: rt.context.operationRowDigest_('Leases', orphanLease),
      }],
    }
  )]);

  const refused = rt.context.reconcileOperation_('OP-00022', {});
  assert.equal(refused.success, false);
  assert.match(refused.errors.join(' '), /unknown tenant: T-999/);
  assert.equal(rt.context.getOperationRecoveryReport_().blocking_count, 1,
    'the dangling reference keeps suppression');
  assert.equal(rt.context.getRows_('AuditLog')
    .filter(row => row.action === 'OPERATION_RECOVERED').length, 0,
    'no recovery evidence is fabricated');
});

test('financial-invariant validation refuses an over-allocated charge', () => {
  const ss = new MockSpreadsheet('INC-13 financial refusal');
  const rt = createRuntime({ ss });
  populateSheet(rt.context, ss, 'Properties', [{
    property_id: 'PROP-01', property_label: 'Demo', address_1: '1 Way', city: 'X',
    state: 'GA', zip: '1', time_zone: 'America/New_York', owner_id: 'OWN-001',
    location_is_fictional: 'True', unit: '', active: 'True', updated_at: 'x',
  }]);
  populateSheet(rt.context, ss, 'Tenants', [{
    tenant_id: 'T-001', name: 'One', first_name: 'One', last_name: '',
    property: 'Demo', property_id: 'PROP-01', unit: '1',
    email: 'one@rent-fixture.test', phone_e164: '', city: '', state: '', zip: '',
    active: 'True', email_allowed: 'True', sms_consent: 'False', sms_opt_out: 'False',
    preferred_channel: 'EMAIL', occupancy: 'OCCUPIED', reminders_paused: 'False',
    reminders_paused_reason: '', reminders_paused_until: '', updated_at: 'old',
  }]);
  populateSheet(rt.context, ss, 'Leases', [{
    lease_id: 'L-001', tenant_id: 'T-001', start_date: '2026-01-01', end_date: '2027-12-31',
    rent_cents: '100000', tenant_rent_cents: '100000', due_day: '1', status: 'ACTIVE',
    renewal_status: 'PENDING', superseded_by_lease_id: '', late_fee_policy_id: '',
    late_fee_cents: '0', updated_at: 'old',
  }]);
  populateSheet(rt.context, ss, 'Payments', [{
    payment_id: 'PMT-00001', tenant_id: 'T-001', received_date: '2026-11-01',
    amount_cents: '10000', reference: 'REF', status: 'RECONCILED',
    reconciled_at: '', reconciled_by: '', reverses_payment_id: '', created_at: 'now', note: '',
  }]);
  populateSheet(rt.context, ss, 'Charges', [{
    charge_id: 'C-00001', lease_id: 'L-001', tenant_id: 'T-001', rent_period: '2026-11',
    category: 'RENT', amount_cents: '5000', due_date: '2026-11-01', policy_id: '',
    status: 'POSTED', created_at: 'now', created_by: 'owner@foundation.test',
    unique_key: 'L-001|2026-11|RENT', note: '',
  }]);
  const allocation = {
    allocation_id: 'AL-00001', payment_id: 'PMT-00001', charge_id: 'C-00001',
    amount_cents: '9000', status: 'ACTIVE', created_at: 'now',
  };
  populateSheet(rt.context, ss, 'Allocations', [allocation]);
  populateSheet(rt.context, ss, 'AuditLog', []);
  rt.context.appendAuditEntriesUnderLock_([operationRow(
    'OPERATION_STARTED', 'OP-00023', {
      action: 'PAYMENT_RECONCILE', audit: [],
      writes: [{
        tab: 'Allocations', key: 'allocation_id', id: 'AL-00001', kind: 'create',
        after_digest: rt.context.operationRowDigest_('Allocations', allocation),
      }],
    }
  )]);

  const refused = rt.context.reconcileOperation_('OP-00023', {});
  assert.equal(refused.success, false);
  assert.match(refused.errors.join(' '), /exceed its amount/);
  assert.equal(rt.context.getOperationRecoveryReport_().blocking_count, 1);
  assert.equal(rt.context.getRows_('AuditLog')
    .filter(row => row.action === 'OPERATION_RECOVERED').length, 0);
});

test('an ADJUSTMENT credit is not treated as an allocation capacity bound', () => {
  const ss = new MockSpreadsheet('INC-13 credit capacity');
  const rt = createRuntime({ ss });
  populateSheet(rt.context, ss, 'Properties', [{
    property_id: 'PROP-01', property_label: 'Demo', address_1: '1 Way', city: 'X',
    state: 'GA', zip: '1', time_zone: 'America/New_York', owner_id: 'OWN-001',
    location_is_fictional: 'True', unit: '', active: 'True', updated_at: 'x',
  }]);
  populateSheet(rt.context, ss, 'Tenants', [{
    tenant_id: 'T-001', name: 'One', first_name: 'One', last_name: '',
    property: 'Demo', property_id: 'PROP-01', unit: '1',
    email: 'one@rent-fixture.test', phone_e164: '', city: '', state: '', zip: '',
    active: 'True', email_allowed: 'True', sms_consent: 'False', sms_opt_out: 'False',
    preferred_channel: 'EMAIL', occupancy: 'OCCUPIED', reminders_paused: 'False',
    reminders_paused_reason: '', reminders_paused_until: '', updated_at: 'old',
  }]);
  populateSheet(rt.context, ss, 'Leases', [{
    lease_id: 'L-001', tenant_id: 'T-001', start_date: '2026-01-01', end_date: '2027-12-31',
    rent_cents: '100000', tenant_rent_cents: '100000', due_day: '1', status: 'ACTIVE',
    renewal_status: 'PENDING', superseded_by_lease_id: '', late_fee_policy_id: '',
    late_fee_cents: '0', updated_at: 'old',
  }]);
  populateSheet(rt.context, ss, 'Payments', [{
    payment_id: 'PMT-00001', tenant_id: 'T-001', received_date: '2026-11-01',
    amount_cents: '10000', reference: 'REF', status: 'RECONCILED',
    reconciled_at: '', reconciled_by: '', reverses_payment_id: '', created_at: 'now', note: '',
  }]);
  populateSheet(rt.context, ss, 'Charges', [{
    charge_id: 'C-00001', lease_id: 'L-001', tenant_id: 'T-001', rent_period: '2026-11',
    category: 'RENT', amount_cents: '5000', due_date: '2026-11-01', policy_id: '',
    status: 'POSTED', created_at: 'now', created_by: 'owner@foundation.test',
    unique_key: 'L-001|2026-11|RENT', note: '',
  }, {
    charge_id: 'C-00002', lease_id: 'L-001', tenant_id: 'T-001', rent_period: '2026-11',
    category: 'ADJUSTMENT', amount_cents: '-2500', due_date: '2026-11-01', policy_id: '',
    status: 'POSTED', created_at: 'now', created_by: 'owner@foundation.test',
    unique_key: 'L-001|2026-11|ADJUSTMENT-1', note: 'Signed credit',
  }]);
  const allocation = {
    allocation_id: 'AL-00001', payment_id: 'PMT-00001', charge_id: 'C-00001',
    amount_cents: '5000', status: 'ACTIVE', created_at: 'now',
  };
  populateSheet(rt.context, ss, 'Allocations', [allocation]);
  populateSheet(rt.context, ss, 'AuditLog', []);
  rt.context.appendAuditEntriesUnderLock_([operationRow(
    'OPERATION_STARTED', 'OP-00024', {
      action: 'PAYMENT_RECONCILE', audit: [],
      writes: [{
        tab: 'Allocations', key: 'allocation_id', id: 'AL-00001', kind: 'create',
        after_digest: rt.context.operationRowDigest_('Allocations', allocation),
      }],
    }
  )]);

  const resolved = rt.context.reconcileOperation_('OP-00024', {});
  assert.equal(resolved.success, true, JSON.stringify(resolved.errors));
  assert.equal(rt.context.getOperationRecoveryReport_().blocking_count, 0);
});

test('an arbitrary evidence note cannot clear a conflicting or unreadable operation', () => {
  const ss = new MockSpreadsheet('INC-13 evidence refused');
  const rt = createRuntime({ ss });
  populateSheet(rt.context, ss, 'Tenants', [{ tenant_id: 'T-001', name: 'One', property_id: 'P-1', active: 'True' }]);
  populateSheet(rt.context, ss, 'AuditLog', [
    operationRow('OPERATION_STARTED', 'OP-00011', {
      action: 'TENANT_SAVE',
      // The live row matches neither digest: record consistency cannot be
      // established, so an owner note must not lift suppression.
      writes: [{
        tab: 'Tenants', key: 'tenant_id', id: 'T-001',
        before_digest: 'cafebabe', after_digest: 'deadbeef',
      }],
    }),
    operationRow('OPERATION_STARTED', 'OP-00012', 'not-json'),
  ]);

  const conflict = rt.context.reconcileOperationByEvidence_('OP-00011', {
    confirmed: true, evidence_ref: 'looked at it', reason: 'seems fine',
  });
  assert.equal(conflict.success, false);
  assert.equal(conflict.classification.status, 'CONFLICT');
  assert.match(conflict.errors.join(' '), /not in a verifiable state/);

  const unreadable = rt.context.reconcileOperationByEvidence_('OP-00012', {
    confirmed: true, evidence_ref: 'looked at it', reason: 'seems fine',
  });
  assert.equal(unreadable.success, false);
  assert.equal(unreadable.classification.status, 'UNREADABLE');
  assert.match(unreadable.errors.join(' '), /not in a verifiable state/);

  assert.equal(rt.context.getOperationRecoveryReport_().blocking_count, 2,
    'both operations remain blocking');
});

test('reconcileOperationByEvidence requires an evidence reference and confirmation', () => {
  const ss = new MockSpreadsheet('INC-13 evidence');
  const rt = createRuntime({ ss });
  populateSheet(rt.context, ss, 'Tenants', [{ tenant_id: 'T-001', name: 'One', property_id: 'P-1', active: 'True' }]);
  populateSheet(rt.context, ss, 'AuditLog', [
    operationRow('OPERATION_STARTED', 'OP-00008', {
      action: 'TENANT_SAVE', writes: [{ tab: 'Tenants', key: 'tenant_id', id: 'T-001' }],
    }),
  ]);
  assert.equal(rt.context.reconcileOperationByEvidence_('OP-00008', {
    confirmed: true, reason: 'checked',
  }).success, false);
  assert.equal(rt.context.reconcileOperationByEvidence_('OP-00008', {
    confirmed: false, evidence_ref: 'r', reason: 'checked',
  }).success, false);
});

// =====================================================================
// B. Scheduler and missed-run safety
// =====================================================================

test('run states distinguish completed, failed, partial, unknown and disabled', () => {
  const c = PURE.classifyNotificationRunState_;
  assert.equal(c('COMPLETE'), 'COMPLETED');
  assert.equal(c('DRY_RUN_COMPLETE'), 'COMPLETED');
  assert.equal(c('TEST_SEND_COMPLETE'), 'COMPLETED');
  assert.equal(c('TEST_SEND_PARTIAL'), 'PARTIAL');
  assert.equal(c('FAILED'), 'FAILED');
  assert.equal(c('BLOCKED_CONFIG'), 'FAILED');
  assert.equal(c('RUNNING'), 'RUNNING');
  assert.equal(c('INTERRUPTED'), 'UNKNOWN');
  assert.equal(c('UNKNOWN_REVIEW'), 'UNKNOWN');
  assert.equal(c('MODE_NOT_LIVE'), 'DISABLED');
  assert.equal(c(''), 'UNKNOWN');
});

test('scheduler health surfaces partial and unknown runs', () => {
  const health = PURE.buildSchedulerRunHealth_([
    { run_id: 'RUN-1', job_name: 'UPCOMING_RENT', scheduled_for: '2026-12-01', started_at: '2026-12-01T09:00:00Z', status: 'COMPLETE' },
    { run_id: 'RUN-2', job_name: 'OVERDUE_RENT', scheduled_for: '2026-12-06', started_at: '2026-12-06T09:00:00Z', status: 'PARTIAL' },
  ]);
  assert.equal(health.latest.state, 'PARTIAL');
  assert.equal(health.attention_required, true);
  assert.equal(health.healthy, false);
  assert.equal(health.state_counts.PARTIAL, 1);
});

// A scheduled (non-preview) run before the review window establishes the
// activation boundary without contributing a "completed" row inside it.
const ACTIVATION_RUN = {
  run_id: 'RUN-20260901-UPCOMING_RENT', job_name: 'UPCOMING_RENT',
  scheduled_for: '2026-09-01', started_at: '2026-09-01T09:00:00Z',
  ended_at: '2026-09-01T09:02:00Z', status: 'COMPLETE',
};

test('missed runs while delivery is disabled are not a review fault', () => {
  const ss = new MockSpreadsheet('INC-13 missed');
  const rt = createRuntime({
    ss, triggers: [schedulerTrigger()],
    properties: { EMAIL_SEND_MODE: 'DISABLED', SMS_SEND_MODE: 'DISABLED' },
  });
  populateSheet(rt.context, ss, 'Leases', FIXTURE.Leases);
  populateSheet(rt.context, ss, 'RunLog', [ACTIVATION_RUN]);
  populateSheet(rt.context, ss, 'AuditLog', [activationEvidence()]);
  const status = plain(rt.context.getNotificationScheduleStatus('2026-12-06'));
  assert.equal(status.success, true, JSON.stringify(status.errors));
  assert.ok(status.missed.length > 0);
  for (const entry of status.missed) {
    assert.equal(entry.intentionally_disabled, true);
    assert.equal(entry.review_required, false);
  }
});

const PROD_LIVE_EMAIL = {
  APP_ENV: 'PROD', EMAIL_SEND_MODE: 'LIVE', EMAIL_ENABLED: 'true',
  LIVE_SEND_ENABLED: 'true', DRY_RUN_DEFAULT: 'false', FEE_AUTO_POST_ENABLED: 'false',
};

test('missed runs while delivery is live require owner review', () => {
  const ss = new MockSpreadsheet('INC-13 missed live');
  const rt = createRuntime({ ss, triggers: [schedulerTrigger()], properties: PROD_LIVE_EMAIL });
  populateSheet(rt.context, ss, 'Leases', FIXTURE.Leases);
  populateSheet(rt.context, ss, 'RunLog', [ACTIVATION_RUN]);
  populateSheet(rt.context, ss, 'AuditLog', [activationEvidence()]);
  const status = plain(rt.context.getNotificationScheduleStatus('2026-12-06'));
  assert.ok(status.missed.length > 0);
  assert.ok(status.missed.every(e => e.review_required === true));
});

test('the missed assessment uses the explicit activation boundary, not RunLog', () => {
  const ss = new MockSpreadsheet('INC-13 activation');
  const rt = createRuntime({ ss });
  populateSheet(rt.context, ss, 'Leases', FIXTURE.Leases);

  // No trigger and no activation evidence: nothing is assessed as missed.
  populateSheet(rt.context, ss, 'RunLog', []);
  populateSheet(rt.context, ss, 'AuditLog', []);
  const none = plain(rt.context.getNotificationScheduleStatus('2026-12-06'));
  assert.equal(none.success, true, JSON.stringify(none.errors));
  assert.deepEqual(none.missed, []);
  assert.equal(none.scheduling_activation_date, '');
  assert.equal(none.scheduling_activation_state, 'NOT_ACTIVATED');
  assert.equal(none.missed_assessment_active, false);

  // A preview row is never activation evidence.
  populateSheet(rt.context, ss, 'RunLog', [{
    run_id: 'RUN-20261125-UPCOMING_RENT-DRY', job_name: 'UPCOMING_RENT',
    scheduled_for: '2026-11-25', status: 'DRY_RUN_COMPLETE',
  }]);
  const previewOnly = plain(rt.context.getNotificationScheduleStatus('2026-12-06'));
  assert.deepEqual(previewOnly.missed, []);
  assert.equal(previewOnly.scheduling_activation_date, '');

  // An explicit activation boundary excludes earlier dates. A later RunLog row
  // is completion evidence only and never moves the boundary.
  const installed = createRuntime({ ss, triggers: [schedulerTrigger()] });
  populateSheet(installed.context, ss, 'AuditLog', [
    activationEvidence('2026-11-30', '2026-11-30T08:00:00-05:00'),
  ]);
  populateSheet(installed.context, ss, 'RunLog', [{
    run_id: 'RUN-20261202-OVERDUE_RENT', job_name: 'OVERDUE_RENT',
    scheduled_for: '2026-12-02', status: 'COMPLETE',
  }]);
  const activated = plain(installed.context.getNotificationScheduleStatus('2026-12-06'));
  assert.equal(activated.scheduling_activation_state, 'ACTIVE');
  assert.equal(activated.scheduling_activation_date, '2026-11-30');
  assert.ok(activated.missed.every(e => e.scheduled_for >= '2026-11-30'));
  assert.equal(activated.missed.some(e => e.scheduled_for === '2026-11-25'), false,
    'the 2026-11-25 upcoming-rent date predates activation');
  assert.equal(activated.missed.some(e => e.scheduled_for === '2026-12-02'), false,
    'a later recorded run is completion evidence for its date');
});

test('an installed trigger without activation evidence is review-required and blocks live dispatch', () => {
  const ss = new MockSpreadsheet('INC-13 activation unknown');
  const rt = createRuntime({ ss, triggers: [schedulerTrigger()], properties: PROD_LIVE_EMAIL });
  populateSheet(rt.context, ss, 'Leases', FIXTURE.Leases);
  populateSheet(rt.context, ss, 'RunLog', []);
  populateSheet(rt.context, ss, 'AuditLog', []);

  const status = plain(rt.context.getNotificationScheduleStatus('2026-12-06'));
  assert.equal(status.success, true, JSON.stringify(status.errors));
  assert.equal(status.scheduling_activation_state, 'ACTIVATION_UNKNOWN');
  assert.equal(status.scheduling_activation_review_required, true);
  assert.equal(status.scheduling_dispatch_blocked, true);
  assert.deepEqual(status.missed, [], 'no boundary means no missed-run conclusion');
  assert.equal(status.missed_assessment_active, false);

  const review = plain(rt.context.getMissedRunReview_('2026-12-02'));
  assert.equal(review.success, true, JSON.stringify(review.errors));
  assert.equal(review.reason, 'ACTIVATION_STATE_UNVERIFIED');
  assert.equal(review.review_required, true);
  assert.equal(review.auto_replay, false);

  const runBefore = rt.context.getRows_('RunLog').length;
  const sendBefore = rt.context.safeGetRows_('SendLog').length;
  const blocked = rt.context.dailyDispatcher_();
  assert.equal(blocked.success, false);
  assert.equal(blocked.error_code, 'SCHEDULER_ACTIVATION_REVIEW_REQUIRED');
  assert.equal(rt.context.getRows_('RunLog').length, runBefore, 'no run evidence is written');
  assert.equal(rt.context.safeGetRows_('SendLog').length, sendBefore, 'no send is recorded');
});

test('a missed first execution is reported from the explicit boundary with no RunLog', () => {
  const ss = new MockSpreadsheet('INC-13 first execution');
  const rt = createRuntime({ ss, triggers: [schedulerTrigger()] });
  populateSheet(rt.context, ss, 'Leases', FIXTURE.Leases);
  populateSheet(rt.context, ss, 'RunLog', []);
  populateSheet(rt.context, ss, 'AuditLog', [
    activationEvidence('2026-11-25', '2026-11-24T08:00:00-05:00'),
  ]);

  const status = plain(rt.context.getNotificationScheduleStatus('2026-12-06'));
  assert.equal(status.success, true, JSON.stringify(status.errors));
  assert.equal(status.scheduling_activation_state, 'ACTIVE');
  assert.equal(status.scheduling_activation_date, '2026-11-25');
  assert.ok(status.missed.some(entry => entry.notice_type === 'UPCOMING_RENT' &&
    entry.scheduled_for === '2026-11-25'),
    'the first expected scheduled execution is a missed run even though no RunLog exists');
});

test('a deactivated interval is excluded from missed-run assessment', () => {
  const ss = new MockSpreadsheet('INC-13 deactivated interval');
  const rt = createRuntime({ ss, triggers: [] });
  populateSheet(rt.context, ss, 'Leases', FIXTURE.Leases);
  populateSheet(rt.context, ss, 'RunLog', []);
  populateSheet(rt.context, ss, 'AuditLog', [
    activationEvidence('2026-11-01', '2026-10-31T08:00:00-04:00'),
    deactivationEvidence('2026-11-25', '2026-11-24T08:00:00-05:00'),
  ]);

  const status = plain(rt.context.getNotificationScheduleStatus('2026-12-06'));
  assert.equal(status.scheduling_activation_state, 'DEACTIVATED');
  assert.equal(status.scheduling_activation_review_required, false);
  assert.equal(status.missed.some(entry => entry.scheduled_for === '2026-11-25'), false,
    'the disabled interval is not an operational fault');

  const review = plain(rt.context.getMissedRunReview_('2026-11-25'));
  assert.equal(review.success, true, JSON.stringify(review.errors));
  assert.equal(review.reason, 'SCHEDULER_DEACTIVATED_INTERVAL');
  assert.equal(review.review_required, false);
  assert.equal(review.auto_replay, false);
});

test('duplicate activation and trigger/evidence mismatches stay review-required', () => {
  const ss = new MockSpreadsheet('INC-13 activation inconsistency');
  const rt = createRuntime({ ss, triggers: [schedulerTrigger()] });
  populateSheet(rt.context, ss, 'Leases', FIXTURE.Leases);
  populateSheet(rt.context, ss, 'AuditLog', [
    activationEvidence('2026-11-01', '2026-10-31T08:00:00-04:00'),
    activationEvidence('2026-11-10', '2026-11-09T08:00:00-05:00'),
  ]);

  const duplicate = plain(rt.context.getNotificationScheduleStatus('2026-12-06'));
  assert.equal(duplicate.scheduling_activation_state, 'INCONSISTENT');
  assert.equal(duplicate.scheduling_activation_review_required, true);
  assert.equal(duplicate.scheduling_dispatch_blocked, true);
  assert.ok(duplicate.scheduling_activation_issues.some(issue =>
    issue.code === 'DUPLICATE_ACTIVATION'));

  // A new activation that starts before the previous disabled interval ends is
  // an overlapping-interval inconsistency, not a healthy reactivation.
  resetSheetRows(ss, 'AuditLog');
  populateSheet(rt.context, ss, 'AuditLog', [
    activationEvidence('2026-11-01', '2026-10-31T08:00:00-04:00'),
    deactivationEvidence('2026-11-10', '2026-11-04T08:00:00-05:00'),
    activationEvidence('2026-11-05', '2026-11-05T08:00:00-05:00'),
  ]);
  const overlap = plain(rt.context.getNotificationScheduleStatus('2026-12-06'));
  assert.equal(overlap.scheduling_activation_state, 'INCONSISTENT');
  assert.ok(overlap.scheduling_activation_issues.some(issue =>
    issue.code === 'OVERLAPPING_ACTIVATION_INTERVAL'));

  // The trigger is installed but the evidence says it was deactivated.
  resetSheetRows(ss, 'AuditLog');
  populateSheet(rt.context, ss, 'AuditLog', [
    activationEvidence('2026-11-01', '2026-10-31T08:00:00-04:00'),
    deactivationEvidence('2026-11-20', '2026-11-19T08:00:00-05:00'),
  ]);
  const mismatch = plain(rt.context.getNotificationScheduleStatus('2026-12-06'));
  assert.equal(mismatch.scheduling_activation_state, 'EVIDENCE_MISMATCH');
  assert.equal(mismatch.scheduling_activation_review_required, true);

  // No trigger but an open activation interval is also a mismatch.
  const openSs = new MockSpreadsheet('INC-13 activation open only');
  const openOnly = createRuntime({ ss: openSs, triggers: [] });
  populateSheet(openOnly.context, openSs, 'Leases', FIXTURE.Leases);
  populateSheet(openOnly.context, openSs, 'AuditLog', [
    activationEvidence('2026-11-01', '2026-10-31T08:00:00-04:00'),
  ]);
  const open = plain(openOnly.context.getNotificationScheduleStatus('2026-12-06'));
  assert.equal(open.scheduling_activation_state, 'EVIDENCE_MISMATCH');
  assert.equal(open.scheduling_activation_review_required, true);
});

test('malformed activation evidence stays review-required and read-only', () => {
  const ss = new MockSpreadsheet('INC-13 malformed activation');
  const rt = createRuntime({ ss, triggers: [schedulerTrigger()] });
  populateSheet(rt.context, ss, 'Leases', FIXTURE.Leases);
  populateSheet(rt.context, ss, 'RunLog', []);
  populateSheet(rt.context, ss, 'AuditLog', [{
    audit_id: 'AUD-10009', at: '2026-11-01T08:00:00-05:00', actor: 'owner@foundation.test',
    action: 'SCHEDULER_ACTIVATED', entity_type: 'SCHEDULER', entity_id: 'DAILY',
    reason: '', before_redacted: '', after_redacted: 'not-json',
  }]);
  const auditBefore = rt.context.getRows_('AuditLog').length;
  const runBefore = rt.context.getRows_('RunLog').length;

  const status = plain(rt.context.getNotificationScheduleStatus('2026-12-06'));
  assert.equal(status.scheduling_activation_state, 'INCONSISTENT');
  assert.equal(status.scheduling_activation_review_required, true);
  assert.ok(status.scheduling_activation_issues.some(issue =>
    issue.code === 'MALFORMED_EVIDENCE'));
  assert.deepEqual(status.missed, []);
  assert.equal(rt.context.getRows_('AuditLog').length, auditBefore);
  assert.equal(rt.context.getRows_('RunLog').length, runBefore);
});

test('unreadable trigger identity and malformed evidence timestamps fail closed', () => {
  const ss = new MockSpreadsheet('INC-13 unreadable trigger id');
  const rt = createRuntime({
    ss,
    triggers: [{
      getHandlerFunction: () => 'dispatchScheduledChannels_',
      getEventType: () => 'CLOCK',
      getUniqueId: () => { throw new Error('id unavailable'); },
    }],
  });
  populateSheet(rt.context, ss, 'Leases', FIXTURE.Leases);
  populateSheet(rt.context, ss, 'AuditLog', [activationEvidence()]);
  const idless = plain(rt.context.getNotificationScheduleStatus('2026-12-06'));
  assert.equal(idless.scheduling_activation_state, 'EVIDENCE_MISMATCH');
  assert.equal(idless.scheduling_activation_review_required, true);
  assert.ok(idless.scheduling_activation_issues.some(issue =>
    issue.code === 'UNREADABLE_TRIGGER_ID'));

  const ss2 = new MockSpreadsheet('INC-13 malformed timestamp');
  const rt2 = createRuntime({ ss: ss2, triggers: [schedulerTrigger()] });
  populateSheet(rt2.context, ss2, 'Leases', FIXTURE.Leases);
  const badEvent = activationEvidence();
  badEvent.at = 'not-a-timestamp';
  populateSheet(rt2.context, ss2, 'AuditLog', [badEvent]);
  const badTime = plain(rt2.context.getNotificationScheduleStatus('2026-12-06'));
  assert.equal(badTime.scheduling_activation_state, 'INCONSISTENT');
  assert.equal(badTime.scheduling_activation_review_required, true);
  assert.ok(badTime.scheduling_activation_issues.some(issue =>
    issue.code === 'INVALID_EVIDENCE_TIMESTAMP'));
});

test('an unresolved channel mode cannot skip the live-dispatch guard', () => {
  const ss = new MockSpreadsheet('INC-13 unknown mode');
  const rt = createRuntime({ ss });
  rt.context.notificationChannelModes_ = () => ({ email: 'INVALID', sms: 'DISABLED' });
  const guard = rt.context.schedulerLiveDispatchGuard_();
  assert.equal(guard.allowed, false);
  assert.equal(guard.error_code, 'SCHEDULER_ACTIVATION_REVIEW_REQUIRED');
});

test('a preview run does not establish scheduled completion', () => {
  const ss = new MockSpreadsheet('INC-13 preview completion');
  const rt = createRuntime({ ss, triggers: [schedulerTrigger()] });
  for (const tab of FIXTURE_TABS) { populateSheet(rt.context, ss, tab, FIXTURE[tab]); }
  populateSheet(rt.context, ss, 'AuditLog', [activationEvidence()]);
  populateSheet(rt.context, ss, 'RunLog', [ACTIVATION_RUN, {
    run_id: 'RUN-20261125-UPCOMING_RENT-DRY', job_name: 'UPCOMING_RENT',
    scheduled_for: '2026-11-25', status: 'DRY_RUN_COMPLETE',
  }]);

  const status = plain(rt.context.getNotificationScheduleStatus('2026-12-06'));
  assert.ok(status.missed.some(e => e.notice_type === 'UPCOMING_RENT' &&
    e.scheduled_for === '2026-11-25'), 'the preview does not complete the scheduled run');

  const review = plain(rt.context.getMissedRunReview_('2026-11-25'));
  assert.equal(review.success, true, JSON.stringify(review.errors));
  assert.ok(review.missed_types.indexOf('UPCOMING_RENT') !== -1);
  assert.notEqual(review.reason, 'ALREADY_RECORDED');
});

test('missed-run review is read-only and never replays', () => {
  const ss = new MockSpreadsheet('INC-13 review');
  const rt = createRuntime({ ss, triggers: [schedulerTrigger()] });
  for (const tab of FIXTURE_TABS) { populateSheet(rt.context, ss, tab, FIXTURE[tab]); }
  populateSheet(rt.context, ss, 'AuditLog', [activationEvidence()]);
  const runBefore = rt.context.getRows_('RunLog').length;
  const auditBefore = rt.context.getRows_('AuditLog').length;

  const review = plain(rt.context.getMissedRunReview_('2026-11-25'));
  assert.equal(review.success, true, JSON.stringify(review.errors));
  assert.equal(review.auto_replay, false);
  assert.equal(review.review_required, false, 'delivery is intentionally disabled');
  assert.equal(review.intentionally_disabled, true);
  assert.deepEqual(review.missed_types, ['UPCOMING_RENT']);
  assert.ok(review.workflows.UPCOMING_RENT);
  assert.equal(rt.context.getRows_('RunLog').length, runBefore, 'no run is written');
  assert.equal(rt.context.getRows_('AuditLog').length, auditBefore, 'no audit is written');

  // A date that already has run evidence is not a missed run.
  const recorded = plain(rt.context.getMissedRunReview_('2026-11-06'));
  assert.equal(recorded.success, true);
  assert.equal(recorded.reason, 'ALREADY_RECORDED');
  assert.equal(recorded.review_required, false);

  // A date outside the bounded review window is refused.
  const outside = plain(rt.context.getMissedRunReview_('2020-01-01'));
  assert.equal(outside.success, false);
  assert.equal(outside.reason, 'OUTSIDE_REVIEW_WINDOW');
});

// =====================================================================
// D. Backup and restore integrity
// =====================================================================

function backupRuntime() {
  const ss = new MockSpreadsheet('INC-13 backup');
  const rt = createRuntime({ ss });
  for (const tab of FIXTURE_TABS) { populateSheet(rt.context, ss, tab, FIXTURE[tab]); }
  return { ss, ...rt };
}

test('createBackup records a BACKUP_CREATED audit row with the owner actor', () => {
  const { context, registry } = backupRuntime();
  const result = context.createBackup();
  assert.ok(result.backupFileId);
  assert.equal(result.audit_recorded, true);
  assert.ok(registry.byId[result.backupFileId], 'a backup workbook was created');
  const audits = context.getRows_('AuditLog').filter(r => r.action === 'BACKUP_CREATED');
  assert.equal(audits.length, 1);
  assert.equal(audits[0].actor, 'owner@foundation.test');
});

test('createBackup reports missing audit evidence instead of claiming success', () => {
  const { ss, context } = backupRuntime();
  const sheet = ss.getSheetByName('AuditLog');
  sheet.writeCount = 0;
  sheet.failAt = 1;
  const result = context.createBackup();
  assert.ok(result.backupFileId);
  assert.equal(result.audit_recorded, false);
  assert.ok(result.audit_warning);
});

test('verifyBackup records a distinct verification outcome', () => {
  const { context } = backupRuntime();
  const backup = context.createWorkbookBackup_();
  const verified = context.verifyBackup(backup.backupFileId);
  assert.equal(verified.restorable, true);
  assert.equal(verified.audit_recorded, true);
  assert.equal(context.getRows_('AuditLog')
    .filter(r => r.action === 'BACKUP_VERIFIED').length, 1);
});

test('backup capture time prefers the recorded snapshot timestamp over mutable Drive metadata', () => {
  const { context, registry } = backupRuntime();
  const backup = context.createWorkbookBackup_();
  registry.driveUpdatedAt[backup.backupFileId] = new Date('2030-01-01T00:00:00Z');
  const capture = context.backupCaptureMs_(backup.backupFileId, { Tenants: [] });
  assert.ok(isFinite(capture) && capture > 0);
  assert.ok(capture < Date.parse('2030-01-01T00:00:00Z'),
    'a rename/move does not extend the backup capture time');
});

test('recordBackupAudit recovers a missing backup audit exactly once', () => {
  const { context } = backupRuntime();
  const backup = context.createWorkbookBackup_();
  // Simulate a backup created outside the audited path.
  const first = context.recordBackupAudit(backup.backupFileId);
  assert.equal(first.success, true);
  assert.equal(first.recorded, true);
  const second = context.recordBackupAudit(backup.backupFileId);
  assert.equal(second.recorded, false);
  assert.equal(second.already_recorded, true);
  assert.equal(context.getRows_('AuditLog')
    .filter(r => r.action === 'BACKUP_CREATED').length, 1);
});

test('restore never erases audit, send or run evidence and preserves newer changes', () => {
  const { ss, context, registry } = backupRuntime();

  // Build a backup snapshot with an older Tenants row and evidence rows that
  // must never be copied over the live workbook.
  const backupSs = new MockSpreadsheet('backup snapshot', registry);
  registry.driveUpdatedAt[backupSs.getId()] = new Date('2026-11-01T00:00:00Z');
  const backupTenants = [
    { tenant_id: 'T-001', name: 'Backup Name', property_id: 'PROP-WR-01', active: 'True', updated_at: '2026-10-01T00:00:00Z' },
    { tenant_id: 'T-003', name: 'Backup Only', property_id: 'PROP-WR-01', active: 'True', updated_at: '2026-10-01T00:00:00Z' },
  ];
  populateSheet(context, backupSs, 'Tenants', backupTenants);
  populateSheet(context, backupSs, 'AuditLog', [{ audit_id: 'AUD-99999', at: '2020-01-01T00:00:00Z', actor: 'backup', action: 'BACKUP_ONLY', entity_type: 'X', entity_id: 'X' }]);
  populateSheet(context, backupSs, 'SendLog', [{ event_key: 'BACKUP|SEND', notice_type: 'UPCOMING_RENT', status: 'SENT', attempted_at: '2020-01-01T00:00:00Z' }]);
  populateSheet(context, backupSs, 'RunLog', [{ run_id: 'RUN-BACKUP', job_name: 'X', scheduled_for: '2020-01-01', started_at: '2020-01-01T00:00:00Z', status: 'COMPLETE' }]);

  // Current workbook: T-001 is newer than the backup; T-002 exists only now.
  const currentSheet = ss.getSheetByName('Tenants');
  const cols = context.getAllTabColumns_('Tenants');
  currentSheet.rows = [];
  currentSheet.lastRow_ = 1;
  currentSheet.lastCol_ = 0;
  currentSheet.setValuesAt(1, 1, [cols]);
  currentSheet.setValuesAt(2, 1, [
    rowFor(cols, {
      tenant_id: 'T-001', name: 'Current Name', property_id: 'PROP-WR-01', active: 'True',
      updated_at: '2026-12-02T00:00:00Z',
    }),
    rowFor(cols, {
      tenant_id: 'T-002', name: 'Newer Only', property_id: 'PROP-WR-01', active: 'True',
      updated_at: '2026-12-02T00:00:00Z',
    }),
  ]);

  const auditBefore = context.getRows_('AuditLog').length;
  const sendBefore = context.getRows_('SendLog').length;
  const runBefore = context.getRows_('RunLog').length;

  const restored = context.restoreBackup(backupSs.getId(), { confirmation: 'RESTORE BACKUP' });
  assert.equal(restored.success, true, JSON.stringify(restored.errors));
  assert.ok(restored.preservedSheets.includes('AuditLog'));
  assert.ok(restored.preservedSheets.includes('SendLog'));
  assert.ok(restored.preservedSheets.includes('RunLog'));

  const tenants = context.getRows_('Tenants');
  const byId = {};
  for (const row of tenants) { byId[row.tenant_id] = row; }
  assert.equal(byId['T-001'].name, 'Current Name', 'newer current change is preserved');
  assert.ok(byId['T-002'], 'a current row absent from the backup is preserved');
  assert.equal(byId['T-003'].name, 'Backup Only', 'a backup-only row is restored');

  assert.equal(context.getRows_('AuditLog').length, auditBefore + 1,
    'evidence rows are preserved and only the restore audit is appended');
  assert.ok(!context.getRows_('AuditLog').some(r => r.audit_id === 'AUD-99999'));
  assert.equal(context.getRows_('SendLog').length, sendBefore);
  assert.equal(context.getRows_('RunLog').length, runBefore);
});

test('a restore write failure is reported truthfully and leaves evidence intact', () => {
  const { ss, context, registry } = backupRuntime();
  const backupSs = new MockSpreadsheet('failing restore snapshot', registry);
  registry.driveUpdatedAt[backupSs.getId()] = new Date('2026-11-01T00:00:00Z');
  populateSheet(context, backupSs, 'Tenants', [{
    tenant_id: 'T-001', name: 'Backup Name', property_id: 'PROP-WR-01', active: 'True',
    updated_at: '2026-10-01T00:00:00Z',
  }]);

  const sheet = ss.getSheetByName('Tenants');
  sheet.writeCount = 0;
  sheet.failAt = 1;

  const auditBefore = context.getRows_('AuditLog').length;
  const restored = context.restoreBackup(backupSs.getId(), { confirmation: 'RESTORE BACKUP' });
  assert.equal(restored.success, false);
  assert.match(restored.errors.join(' '), /Tenants/);
  assert.ok(context.getRows_('AuditLog').length >= auditBefore);
  assert.ok(context.getRows_('AuditLog').some(r => r.action === 'BACKUP_RESTORE_FAILED'));
});

test('restore refuses a non-canonical target header instead of shadowing rows', () => {
  const { ss, context, registry } = backupRuntime();
  const backupSs = new MockSpreadsheet('header snapshot', registry);
  registry.driveUpdatedAt[backupSs.getId()] = new Date('2026-11-01T00:00:00Z');
  populateSheet(context, backupSs, 'Tenants', [{
    tenant_id: 'T-001', name: 'Backup', property_id: 'PROP-WR-01', active: 'True',
    updated_at: '2026-10-01T00:00:00Z',
  }]);

  const sheet = ss.getSheetByName('Tenants');
  const cols = context.getAllTabColumns_('Tenants');
  sheet.setValuesAt(1, 1, [cols.concat(['updated_at'])]);
  const restored = context.restoreBackup(backupSs.getId(), { confirmation: 'RESTORE BACKUP' });
  assert.equal(restored.success, false);
  assert.ok(restored.skippedSheets.includes('Tenants'));
  assert.match(restored.errors.join(' '), /non-canonical header/);
});

test('restore reports missing audit evidence instead of silently succeeding', () => {
  const { ss, context, registry } = backupRuntime();
  const backupSs = new MockSpreadsheet('audit-failure snapshot', registry);
  registry.driveUpdatedAt[backupSs.getId()] = new Date('2026-11-01T00:00:00Z');
  populateSheet(context, backupSs, 'Tenants', [{
    tenant_id: 'T-001', name: 'Backup', property_id: 'PROP-WR-01', active: 'True',
    updated_at: '2028-10-01T00:00:00Z',
  }]);
  const auditSheet = ss.getSheetByName('AuditLog');
  auditSheet.writeCount = 0;
  auditSheet.failAt = 1;

  const restored = context.restoreBackup(backupSs.getId(), { confirmation: 'RESTORE BACKUP' });
  assert.equal(restored.success, true, JSON.stringify(restored.errors));
  assert.equal(restored.audit_recorded, false);
  assert.ok(restored.audit_warning);
});

test('restore reconciles SMS consent and keeps an opt-out sticky', () => {
  const { ss, context, registry } = backupRuntime();
  const backupSs = new MockSpreadsheet('consent snapshot', registry);
  registry.driveUpdatedAt[backupSs.getId()] = new Date('2026-11-01T00:00:00Z');
  populateSheet(context, backupSs, 'Tenants', [{
    tenant_id: 'T-001', name: 'Backup', property_id: 'PROP-WR-01', active: 'True',
    sms_consent: 'True', sms_opt_out: 'False', email_allowed: 'True',
    updated_at: '2026-12-01T00:00:00Z',
  }]);

  const sheet = ss.getSheetByName('Tenants');
  const cols = context.getAllTabColumns_('Tenants');
  sheet.rows = [];
  sheet.lastRow_ = 1;
  sheet.lastCol_ = 0;
  sheet.setValuesAt(1, 1, [cols]);
  sheet.setValuesAt(2, 1, [rowFor(cols, {
    tenant_id: 'T-001', name: 'Current', property_id: 'PROP-WR-01', active: 'True',
    sms_consent: 'False', sms_opt_out: 'True', email_allowed: 'False',
    updated_at: '2026-10-01T00:00:00Z',
  })]);

  const restored = context.restoreBackup(backupSs.getId(), { confirmation: 'RESTORE BACKUP' });
  assert.equal(restored.success, true, JSON.stringify(restored.errors));
  const row = context.getRows_('Tenants').find(r => r.tenant_id === 'T-001');
  assert.equal(row.sms_consent, 'False', 'a backup never grants SMS consent');
  assert.equal(row.sms_opt_out, 'True', 'an opt-out stays sticky across a restore');
});

test('a malformed delivery mode is reported as invalid, not silently disabled', () => {
  const ctx = pureContext();
  ctx.readEmailScriptProperties_ = function () { throw new Error('unreadable'); };
  const modes = ctx.notificationChannelModes_();
  assert.equal(modes.email, 'INVALID');
});

test('restoreBackup requires the exact confirmation phrase', () => {
  const { context } = backupRuntime();
  const result = context.restoreBackup('some-id', { confirmation: 'yes' });
  assert.equal(result.success, false);
  assert.match(result.errors.join(' '), /RESTORE BACKUP/);
});

// =====================================================================
// E. Read-only data readiness
// =====================================================================

test('data readiness flags unverified rent, invalid late fee, orphans and unresolved operations', () => {
  const ss = new MockSpreadsheet('INC-13 readiness');
  const rt = createRuntime({ ss });
  populateSheet(rt.context, ss, 'Properties', [{ property_id: 'PROP-1', property_label: 'P1', active: 'True' }]);
  populateSheet(rt.context, ss, 'Tenants', [{ tenant_id: 'T-001', name: 'One', property_id: 'PROP-1', active: 'True' }]);
  populateSheet(rt.context, ss, 'Leases', [
    { lease_id: 'L-001', tenant_id: 'T-001', start_date: '2026-01-01', end_date: '2027-01-01', rent_cents: '150000', tenant_rent_cents: '', due_day: '1', status: 'ACTIVE', late_fee_cents: '' },
    { lease_id: 'L-002', tenant_id: 'T-999', start_date: '2026-01-01', end_date: '2027-01-01', rent_cents: '150000', tenant_rent_cents: '150000', due_day: '1', status: 'ACTIVE', late_fee_cents: '0' },
  ]);
  populateSheet(rt.context, ss, 'Charges', [{ charge_id: 'C-00001', lease_id: 'L-999', tenant_id: 'T-001', rent_period: '2026-12', category: 'RENT', amount_cents: '1', status: 'POSTED', created_at: 'x' }]);
  populateSheet(rt.context, ss, 'Payments', []);
  populateSheet(rt.context, ss, 'Allocations', []);
  populateSheet(rt.context, ss, 'Holds', []);
  populateSheet(rt.context, ss, 'Reconciliation', []);
  populateSheet(rt.context, ss, 'AuditLog', [
    operationRow('OPERATION_STARTED', 'OP-00009', {
      action: 'TENANT_SAVE', writes: [{ tab: 'Tenants', key: 'tenant_id', id: 'T-001' }],
    }),
  ]);

  const report = plain(rt.context.getDataReadinessReport_());
  assert.equal(report.success, true);
  assert.equal(report.ready, false);
  const codes = report.issues.map(i => i.code);
  assert.ok(codes.includes('TENANT_RENT_UNRECORDED'));
  assert.ok(codes.includes('LATE_FEE_AMOUNT_INVALID'));
  assert.ok(codes.includes('LEASE_TENANT_MISSING'));
  assert.ok(codes.includes('CHARGE_LEASE_MISSING'));
  assert.ok(codes.includes('UNRESOLVED_OPERATION'));
  assert.equal(report.notification_suppression_scope, 'AFFECTED_RECORDS');
  assert.equal(report.unresolved_operations.length, 1);
});

test('data readiness flags a paused tenant with an invalid resume date', () => {
  const ss = new MockSpreadsheet('INC-13 pause readiness');
  const rt = createRuntime({ ss });
  populateSheet(rt.context, ss, 'Properties', [{ property_id: 'PROP-1', property_label: 'P1', active: 'True' }]);
  populateSheet(rt.context, ss, 'Tenants', [{
    tenant_id: 'T-001', name: 'One', property_id: 'PROP-1', active: 'True',
    reminders_paused: 'True', reminders_paused_reason: 'Temporary',
    reminders_paused_until: 'not-a-date',
  }]);
  for (const tab of ['Leases', 'Charges', 'Payments', 'Allocations', 'Holds', 'Reconciliation', 'AuditLog']) {
    populateSheet(rt.context, ss, tab, []);
  }
  const report = plain(rt.context.getDataReadinessReport_());
  assert.ok(report.issues.some(i => i.code === 'PAUSE_RESUME_DATE_INVALID'));
});

test('data readiness is read-only', () => {
  const ss = new MockSpreadsheet('INC-13 readiness read-only');
  const rt = createRuntime({ ss });
  for (const tab of FIXTURE_TABS) { populateSheet(rt.context, ss, tab, FIXTURE[tab]); }
  const before = {};
  for (const tab of FIXTURE_TABS) { before[tab] = rt.context.getRows_(tab).length; }
  rt.context.getDataReadinessReport_();
  for (const tab of FIXTURE_TABS) {
    assert.equal(rt.context.getRows_(tab).length, before[tab], tab + ' is unchanged');
  }
});

// =====================================================================
// Security
// =====================================================================

test('new production-hardening RPCs exist and are owner-gated', () => {
  const rt = createRuntime({ active: 'intruder@example.test', effective: 'intruder@example.test' });
  const names = ['pauseTenantReminders', 'resumeTenantReminders',
    'reconcileOperationByEvidence', 'getMissedRunReview', 'getSchedulerHealth',
    'getDataReadinessReport', 'recordBackupAudit', 'restoreBackup'];
  for (const name of names) {
    assert.equal(typeof rt.context[name], 'function', name + ' is a public RPC');
  }
  for (const call of [
    () => rt.context.pauseTenantReminders({ tenant_id: 'T-001', reason: 'x' }),
    () => rt.context.resumeTenantReminders('T-001', 'x'),
    () => rt.context.reconcileOperationByEvidence('OP-00001', {}),
    () => rt.context.getMissedRunReview('2026-11-25', {}),
    () => rt.context.getSchedulerHealth(),
    () => rt.context.getDataReadinessReport(),
    () => rt.context.recordBackupAudit('id'),
    () => rt.context.restoreBackup('id', {}),
  ]) {
    assert.throws(call, /Access denied/);
  }
});

test('tenant and lease rows and dashboard actions use data attributes, not inline handlers', () => {
  const html = readFileSync(`${root}src/ui/Index.html`, 'utf8');
  assert.ok(html.includes('data-tenant-action="view"'));
  assert.ok(html.includes('data-tenant-id='));
  assert.ok(html.includes('data-lease-action="view"'));
  assert.ok(html.includes('data-lease-id='));
  assert.ok(html.includes('data-tenant-detail-action="pause"'));
  assert.ok(html.includes('data-dashboard-page='));
  assert.ok(html.includes('data-recovery-evidence='));
  assert.ok(html.includes('ledger: true'), 'unresolved-operation attention opens the Ledger');
  assert.ok(html.includes("actionPage === 'ledger'"));
  assert.equal(/onclick="showTenantDetail\(/.test(html), false);
  assert.equal(/onclick="showLeaseDetail\(/.test(html), false);
  assert.equal(/data-tenant-id="' \+ t\.tenant_id/.test(html), false,
    'identifiers are escaped into the attribute');
});
