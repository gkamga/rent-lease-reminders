import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import { root, sourceFiles } from './apps-script.mjs';

/**
 * INC-07 test runtime.
 *
 * Unlike the default helper, this runtime supplies an opt-in MailApp double so
 * adapter, planner and dispatcher tests can submit "email" without any network
 * or provider access. The double records every call; nothing leaves the process.
 */

export const OWNER = 'owner@foundation.test';
export const TZ = 'America/New_York';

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
        if (src[i + 1] === '"') { field += '"'; i++; } else { quoted = false; }
      } else { field += ch; }
    } else if (ch === '"') { quoted = true; }
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else if (ch !== '\r') { field += ch; }
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows;
}

export function loadCsvRows(name) {
  const raw = parseCsv(readFileSync(join(root, 'test-data/csv', `${name}.csv`), 'utf8'));
  const headers = raw[0];
  return raw.slice(1).filter(row => row.some(value => value !== '')).map(row => {
    const object = {};
    headers.forEach((header, index) => { object[header] = row[index] === undefined ? '' : row[index]; });
    return object;
  });
}

export const FIXTURE_TABS = ['Landlords', 'Properties', 'Tenants', 'Leases', 'Charges',
  'Payments', 'Allocations', 'FeePolicies', 'Reconciliation', 'Holds', 'Templates',
  'SendLog', 'RunLog', 'AuditLog', 'Settings', 'OutstandingRent'];

export function fixtureData() {
  const data = {};
  for (const tab of FIXTURE_TABS) { data[tab] = loadCsvRows(tab); }
  return data;
}

const DEFAULT_PROPERTIES = {
  APP_ENV: 'DEV',
  ADMIN_EMAIL: OWNER,
  APP_TIME_ZONE: TZ,
};

export function liveProperties(extra = {}) {
  return {
    ...DEFAULT_PROPERTIES,
    APP_ENV: 'PROD',
    EMAIL_SEND_MODE: 'LIVE',
    EMAIL_ENABLED: 'true',
    LIVE_SEND_ENABLED: 'true',
    DRY_RUN_DEFAULT: 'false',
    SMS_ENABLED: 'false',
    FEE_AUTO_POST_ENABLED: 'false',
    REQUIRE_RECONCILIATION_READY: 'true',
    OVERDUE_FEE_ONLY_ENABLED: 'false',
    EMAIL_KILL_SWITCH: 'false',
    EMAIL_FROM_NAME: 'Synthetic Rent Manager',
    EMAIL_REPLY_TO: OWNER,
    EMAIL_ALERT_RECIPIENT: OWNER,
    EMAIL_SEND_WINDOW_START: '00:00',
    EMAIL_SEND_WINDOW_END: '23:59',
    EMAIL_SENDER_APPROVED_BY: 'synthetic-owner',
    EMAIL_COPY_APPROVED_BY: 'synthetic-owner',
    EMAIL_MAX_RECIPIENTS_PER_RUN: '50',
    ...extra,
  };
}

export function testProperties(extra = {}) {
  return {
    ...DEFAULT_PROPERTIES,
    EMAIL_SEND_MODE: 'TEST',
    EMAIL_ENABLED: 'true',
    LIVE_SEND_ENABLED: 'false',
    DRY_RUN_DEFAULT: 'true',
    SMS_ENABLED: 'false',
    FEE_AUTO_POST_ENABLED: 'false',
    REQUIRE_RECONCILIATION_READY: 'true',
    OVERDUE_FEE_ONLY_ENABLED: 'false',
    EMAIL_KILL_SWITCH: 'false',
    EMAIL_FROM_NAME: 'Synthetic Rent Manager',
    EMAIL_REPLY_TO: OWNER,
    EMAIL_ALERT_RECIPIENT: OWNER,
    EMAIL_TEST_RECIPIENTS: 'tester@example.test',
    ...extra,
  };
}

/** Settings tab rows consistent with the requested mode. */
export function emailSettingsRows(mode) {
  const base = [
    { key: 'timezone', value: TZ, updated_at: '', updated_by: '' },
    { key: 'REQUIRE_RECONCILIATION_READY', value: 'true', updated_at: '', updated_by: '' },
    { key: 'OVERDUE_FEE_ONLY_ENABLED', value: 'false', updated_at: '', updated_by: '' },
    { key: 'SMS_ENABLED', value: 'false', updated_at: '', updated_by: '' },
    { key: 'FEE_AUTO_POST_ENABLED', value: 'false', updated_at: '', updated_by: '' },
  ];
  if (mode === 'DISABLED') {
    return base.concat([
      { key: 'EMAIL_ENABLED', value: 'false', updated_at: '', updated_by: '' },
      { key: 'LIVE_SEND_ENABLED', value: 'false', updated_at: '', updated_by: '' },
      { key: 'DRY_RUN_DEFAULT', value: 'true', updated_at: '', updated_by: '' },
    ]);
  }
  if (mode === 'TEST') {
    return base.concat([
      { key: 'EMAIL_ENABLED', value: 'true', updated_at: '', updated_by: '' },
      { key: 'LIVE_SEND_ENABLED', value: 'false', updated_at: '', updated_by: '' },
      { key: 'DRY_RUN_DEFAULT', value: 'true', updated_at: '', updated_by: '' },
    ]);
  }
  return base.concat([
    { key: 'EMAIL_ENABLED', value: 'true', updated_at: '', updated_by: '' },
    { key: 'LIVE_SEND_ENABLED', value: 'true', updated_at: '', updated_by: '' },
    { key: 'DRY_RUN_DEFAULT', value: 'false', updated_at: '', updated_by: '' },
  ]);
}

class MockSheet {
  constructor(name, shared) { this.name = name; this.shared = shared; this.rows = []; }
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
    for (const row of this.rows) { last = Math.max(last, (row || []).length); }
    return last;
  }
  getRange(row, col, numRows, numCols) {
    return new MockRange(this, row, col, numRows || 1, numCols || 1);
  }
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
        const rowIndex = this.row + r - 1;
        const colIndex = this.col + c - 1;
        const row = this.sheet.rows[rowIndex];
        rowArr.push(row !== undefined && row[colIndex] !== undefined ? row[colIndex] : '');
      }
      result.push(rowArr);
    }
    return result;
  }
  setValues(data) {
    this.sheet.shared.writes++;
    this.sheet.shared.events.push('write');
    for (let r = 0; r < data.length; r++) {
      const rowIndex = this.row + r - 1;
      while (this.sheet.rows.length <= rowIndex) { this.sheet.rows.push([]); }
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
  constructor(name, shared) { this.name = name; this.shared = shared; this.sheets = {}; }
  getId() { return 'mock-email'; }
  getName() { return this.name; }
  getSheetByName(name) { return this.sheets[name] || null; }
  insertSheet(name) {
    const sheet = new MockSheet(name, this.shared);
    this.sheets[name] = sheet;
    return sheet;
  }
  getSheets() { return Object.values(this.sheets); }
  getSpreadsheetTimeZone() { return TZ; }
}

function formatLocalClock(date, timeZone) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone, hour12: false, hour: '2-digit', minute: '2-digit',
  }).formatToParts(date);
  let hour = '00';
  let minute = '00';
  for (const part of parts) {
    if (part.type === 'hour') { hour = part.value; }
    if (part.type === 'minute') { minute = part.value; }
  }
  if (hour === '24') { hour = '00'; }
  return `${hour}:${minute}`;
}

/**
 * Build a workbook runtime with a MailApp double.
 *
 * options: {properties, tabs, mode, active, effective, quota, now}
 */
export function createEmailRuntime(options = {}) {
  const shared = {
    writes: 0,
    events: [],
    sends: [],
    mailOptions: [],
    lockHeld: false,
    lockHeldDuringSend: null,
    quotaRemaining: options.quota === undefined ? 100 : options.quota,
    quotaError: false,
    mailBehavior: null,
    now: options.now instanceof Date ? options.now.getTime() : (options.now || Date.now()),
    alertBehavior: null,
  };
  const ss = new MockSpreadsheet('email-test', shared);
  const properties = { ...(options.properties || DEFAULT_PROPERTIES) };
  const data = options.tabs || fixtureData();

  const sandbox = {
    LockService: {
      getScriptLock: () => ({
        tryLock: () => { shared.events.push('lock'); shared.lockHeld = true; return true; },
        releaseLock: () => { shared.events.push('release'); shared.lockHeld = false; },
      }),
    },
    SpreadsheetApp: {
      getActiveSpreadsheet: () => { shared.events.push('open'); return ss; },
      openById: () => { shared.events.push('open'); return ss; },
      flush: () => shared.events.push('flush'),
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperties: () => ({ ...properties }),
        getProperty: key => (properties[key] !== undefined ? properties[key] : null),
      }),
    },
    Session: {
      getActiveUser: () => ({
        getEmail() { return options.active === undefined ? OWNER : options.active; },
      }),
      getEffectiveUser: () => ({ getEmail: () => options.effective || OWNER }),
      getScriptTimeZone: () => TZ,
    },
    Utilities: {
      sleep: () => {},
      formatDate: (date, timeZone, format) => {
        if (format === 'HH:mm') { return formatLocalClock(date, timeZone); }
        return date.toISOString();
      },
      computeDigest: (_algorithm, text) =>
        Array.from(createHash('sha256').update(String(text), 'utf8').digest()),
      DigestAlgorithm: { SHA_256: 'SHA_256' },
      Charset: { UTF_8: 'UTF-8' },
    },
    MailApp: {
      sendEmail(mailOptions) {
        shared.lockHeldDuringSend = shared.lockHeld;
        shared.sends.push(mailOptions);
        shared.mailOptions.push(mailOptions);
        if (shared.mailBehavior) { return shared.mailBehavior(mailOptions, shared); }
        return undefined;
      },
      getRemainingDailyQuota() {
        if (shared.quotaError) { throw new Error('quota unavailable'); }
        return shared.quotaRemaining;
      },
    },
    Logger: { log: () => {} },
    HtmlService: { createTemplateFromFile: () => ({ evaluate: () => ({}) }) },
    console,
  };

  const context = vm.createContext(sandbox);
  for (const file of sourceFiles) {
    vm.runInContext(readFileSync(join(root, file), 'utf8'), context, { filename: file });
  }

  for (const tabName of context.getAllTabNames_()) {
    const sheet = ss.insertSheet(tabName);
    const columns = context.getAllTabColumns_(tabName);
    sheet.rows = [columns.slice()];
    for (const row of data[tabName] || []) {
      sheet.rows.push(columns.map(column => (row[column] !== undefined ? row[column] : '')));
    }
  }

  function setTabRows(tabName, rows) {
    const sheet = ss.getSheetByName(tabName);
    const columns = context.getAllTabColumns_(tabName);
    sheet.rows = [columns.slice()];
    for (const row of rows || []) {
      sheet.rows.push(columns.map(column => (row[column] !== undefined ? row[column] : '')));
    }
  }

  function rowsOf(tabName) {
    const sheet = ss.getSheetByName(tabName);
    if (!sheet) { return []; }
    const headers = sheet.rows[0] || [];
    return sheet.rows.slice(1).map(row => {
      const object = {};
      headers.forEach((header, index) => { object[header] = row[index] === undefined ? '' : row[index]; });
      return object;
    }).filter(row => Object.values(row).some(value => value !== ''));
  }

  return { context, ss, shared, properties, setTabRows, rowsOf };
}

export function plain(value) { return JSON.parse(JSON.stringify(value)); }
