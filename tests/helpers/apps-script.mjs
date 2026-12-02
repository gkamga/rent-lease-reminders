import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

export const root = fileURLToPath(new URL('../../', import.meta.url));
export const sourceFiles = ['src/config/Config.gs', 'src/security/Auth.gs', 'src/Code.gs',
  'src/services/Schema.gs', 'src/services/Storage.gs', 'src/services/Import.gs', 'src/services/Backup.gs',
  'src/services/DateTime.gs', 'src/services/Validation.gs', 'src/services/TenantLease.gs',
  'src/services/LedgerMath.gs', 'src/services/RentLedger.gs',
  'src/services/LateFee.gs', 'src/services/OutstandingRent.gs', 'src/services/Reconciliation.gs', 'src/services/Dashboard.gs',
  'src/services/Operations.gs', 'src/services/Reporting.gs',
  'src/notifications/Calendar.gs', 'src/notifications/Settings.gs',
  'src/notifications/SmsSettings.gs', 'src/notifications/SmsAdapter.gs',
  'src/notifications/Templates.gs', 'src/notifications/Idempotency.gs',
  'src/notifications/Eligibility.gs', 'src/notifications/Dispatcher.gs',
  'src/notifications/TriggerInstaller.gs',
  'src/notifications/EmailSettings.gs', 'src/notifications/EmailAdapter.gs',
  'src/notifications/EmailPlanner.gs', 'src/notifications/EmailDispatcher.gs',
  'src/notifications/EmailTesting.gs',
  'src/notifications/SmsTemplates.gs', 'src/notifications/SmsPlanner.gs',
  'src/notifications/SmsDispatcher.gs', 'src/notifications/SmsStatus.gs'];
export const owner = 'owner@foundation.test';

export function runtime({ properties = {}, active = owner, effective = owner, identityError = false } = {}) {
  const calls = { templates: [], evaluations: 0, privileged: [], frameModes: [] };
  const output = {
    setTitle(title) { calls.title = title; return this; },
    addMetaTag(name, value) { calls.meta = { name, value }; return this; },
    setXFrameOptionsMode(mode) { calls.frameModes.push(mode); return this; },
  };
  const template = { evaluate() { calls.evaluations++; calls.health = this.health; return output; } };
  const sandbox = {
    PropertiesService: {
      getScriptProperties: () => ({ getProperties: () => ({ APP_ENV: 'DEV', ADMIN_EMAIL: owner, ...properties }) }),
    },
    Session: {
      getActiveUser: () => ({ getEmail() { if (identityError) { throw new Error('identity unavailable'); } return active; } }),
      getEffectiveUser: () => ({ getEmail: () => effective }),
    },
    HtmlService: { createTemplateFromFile(name) { calls.templates.push(name); return template; } },
  };
  for (const service of ['MailApp', 'GmailApp', 'UrlFetchApp', 'SpreadsheetApp', 'ScriptApp', 'DriveApp']) {
    sandbox[service] = new Proxy({}, { get() { calls.privileged.push(service); throw new Error(`Unexpected ${service} access`); } });
  }
  const context = vm.createContext(sandbox);
  for (const path of sourceFiles) {
    vm.runInContext(readFileSync(`${root}${path}`, 'utf8'), context, { filename: path });
  }
  return { context, calls, output };
}

export function plain(value) { return JSON.parse(JSON.stringify(value)); }
