import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import test from 'node:test';
import { root, sourceFiles } from './helpers/apps-script.mjs';

/**
 * INC-06 I6-09 trigger management tests.
 *
 * TriggerInstaller.gs is the only module allowed to reference ScriptApp. It is
 * exercised here with a strict ScriptApp double: every call is recorded, and a
 * refusal must leave the project trigger list unchanged.
 */

const OWNER = 'owner@foundation.test';
const HANDLER = 'dispatchScheduledChannels_';
const TIME_ZONE = 'America/New_York';

function makeTrigger({ handler, eventType = 'CLOCK', uniqueId = 'trigger-1' } = {}) {
  return {
    getHandlerFunction: () => handler,
    getEventType: () => eventType,
    getUniqueId: () => uniqueId,
  };
}

function createScriptAppMock(options = {}) {
  const state = {
    triggers: (options.existing || []).slice(),
    newTriggerCalls: [],
    builders: [],
    deleted: [],
    inspectionCount: 0,
  };
  const EventType = { CLOCK: 'CLOCK', ON_EDIT: 'ON_EDIT' };
  const ScriptApp = {
    EventType,
    getProjectTriggers() {
      state.inspectionCount++;
      if (options.failInspect) { throw new Error('inspection unavailable'); }
      return state.triggers.slice();
    },
    newTrigger(handler) {
      state.newTriggerCalls.push(handler);
      const configuration = { everyDays: null, hour: null, timezone: null };
      const builder = {
        timeBased() { return builder; },
        everyDays(days) { configuration.everyDays = days; return builder; },
        atHour(hour) { configuration.hour = hour; return builder; },
        inTimezone(timeZone) { configuration.timezone = timeZone; return builder; },
        create() {
          if (options.failCreate) { throw new Error('create unavailable'); }
          state.builders.push({ ...configuration });
          const trigger = makeTrigger({
            handler, eventType: EventType.CLOCK, uniqueId: 'created-trigger',
          });
          state.triggers.push(trigger);
          return trigger;
        },
      };
      return builder;
    },
    deleteTrigger(trigger) {
      if (options.failDelete) { throw new Error('delete unavailable'); }
      const index = state.triggers.indexOf(trigger);
      if (index === -1) { throw new Error('unknown trigger'); }
      state.triggers.splice(index, 1);
      state.deleted.push(trigger);
    },
  };
  return { ScriptApp, state };
}

class TriggerSheet {
  constructor(name) {
    this.name = name;
    this.rows = [];
    this.writeCount = 0;
    this.failAt = 0;
  }
  getName() { return this.name; }
  getLastRow() { return this.rows.length; }
  getLastColumn() { return Math.max(0, ...this.rows.map(row => row.length)); }
  getSpreadsheetTimeZone() { return TIME_ZONE; }
  getRange(row, column, numRows = 1, numCols = 1) {
    const sheet = this;
    return {
      getValues() {
        const result = [];
        for (let r = 0; r < numRows; r++) {
          const line = sheet.rows[row + r - 1] || [];
          const values = [];
          for (let c = 0; c < numCols; c++) {
            const value = line[column + c - 1];
            values.push(value === undefined ? '' : value);
          }
          result.push(values);
        }
        return result;
      },
      setValues(data) {
        sheet.writeCount++;
        if (sheet.failAt && sheet.writeCount === sheet.failAt) {
          throw new Error('INJECTED_WRITE_FAILURE:' + sheet.name);
        }
        for (let r = 0; r < data.length; r++) {
          const index = row + r - 1;
          while (sheet.rows.length <= index) { sheet.rows.push([]); }
          for (let c = 0; c < (data[r] || []).length; c++) {
            sheet.rows[index][column + c - 1] = data[r][c];
          }
        }
      },
      setFontWeight() {},
      setNumberFormat() {},
    };
  }
}

class TriggerSpreadsheet {
  constructor() { this.sheets = {}; }
  getId() { return 'trigger-test-spreadsheet'; }
  getName() { return 'trigger-tests'; }
  getSheetByName(name) { return this.sheets[name] || null; }
  insertSheet(name) {
    const sheet = new TriggerSheet(name);
    this.sheets[name] = sheet;
    return sheet;
  }
}

function populateSettings(ss, rows) {
  const sheet = ss.insertSheet('Settings');
  sheet.getRange(1, 1, 1, 2).setValues([['key', 'value']]);
  if (rows && rows.length) {
    sheet.getRange(2, 1, rows.length, 2).setValues(rows.map(row => (
      Array.isArray(row) ? [row[0], row[1]] : [row.key, row.value]
    )));
  }
}

function createRuntime(options = {}) {
  const log = [];
  const lockState = { held: false };
  const properties = {
    APP_ENV: options.environment || 'DEV',
    ADMIN_EMAIL: OWNER,
    ...(options.timeZone === null ? {} : {
      APP_TIME_ZONE: options.timeZone === undefined ? TIME_ZONE : options.timeZone,
    }),
    ...(options.properties || {}),
  };
  const ss = new TriggerSpreadsheet();
  if (options.settingsRows) { populateSettings(ss, options.settingsRows); }
  const scriptApp = createScriptAppMock(options);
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
    PropertiesService: {
      getScriptProperties: () => ({
        getProperties: () => ({ ...properties }),
        getProperty: key => (properties[key] === undefined ? null : properties[key]),
      }),
    },
    Session: {
      getActiveUser: () => ({
        getEmail() { return options.active === undefined ? OWNER : options.active; },
      }),
      getEffectiveUser: () => ({
        getEmail: () => (options.effective === undefined ? OWNER : options.effective),
      }),
      getScriptTimeZone: () => (options.scriptTimeZone === undefined
        ? TIME_ZONE : options.scriptTimeZone),
    },
    Logger: { log: message => log.push(String(message)) },
    console,
    ScriptApp: scriptApp.ScriptApp,
  };
  const context = vm.createContext(sandbox);
  for (const file of sourceFiles) {
    vm.runInContext(readFileSync(join(root, file), 'utf8'), context, { filename: file });
  }
  return { context, state: scriptApp.state, log, ss };
}

function countOf(text, value) {
  return text.split(value).length - 1;
}

function allSourceFiles() {
  return readdirSync(join(root, 'src'), { recursive: true })
    .filter(path => String(path).endsWith('.gs'))
    .map(path => join('src', String(path)));
}

// ---------------------------------------------------------------------------
// Installation
// ---------------------------------------------------------------------------

test('installs exactly one daily time-driven trigger for the private handler', () => {
  const { context, state, log } = createRuntime();
  const result = context.installDailyScheduler_();

  assert.equal(result.ok, true);
  assert.equal(result.installed, true);
  assert.equal(result.already_installed, false);
  assert.equal(result.handler, HANDLER);
  assert.equal(result.timezone, TIME_ZONE);
  assert.equal(result.hour, 9);
  assert.deepEqual(Array.from(state.newTriggerCalls), [HANDLER]);
  assert.deepEqual(state.builders, [{ everyDays: 1, hour: 9, timezone: TIME_ZONE }]);
  assert.equal(state.triggers.length, 1);
  assert.equal(state.triggers[0].getHandlerFunction(), HANDLER);
  assert.ok(log.some(line => line.includes('Daily scheduler installed')));
});

test('a second install is idempotent and creates no duplicate', () => {
  const { context, state } = createRuntime();
  context.installDailyScheduler_();
  const result = context.installDailyScheduler_();

  assert.equal(result.ok, true);
  assert.equal(result.installed, false);
  assert.equal(result.already_installed, true);
  assert.equal(result.trigger_count, 1);
  assert.equal(state.newTriggerCalls.length, 1, 'the builder runs only once');
  assert.equal(state.triggers.length, 1);
});

function auditRows(context, action) {
  return context.getRows_('AuditLog').filter(row => row.action === action);
}

function prepareAuditSheet(ss) {
  const sheet = ss.getSheetByName('AuditLog') || ss.insertSheet('AuditLog');
  sheet.getRange(1, 1, 1, 9).setValues([[
    'audit_id', 'at', 'actor', 'action', 'entity_type', 'entity_id',
    'reason', 'before_redacted', 'after_redacted',
  ]]);
  sheet.writeCount = 0;
  sheet.failAt = 0;
  return sheet;
}

test('install records exactly one explicit activation boundary and a repeat records none', () => {
  const { context, state } = createRuntime();
  const first = context.installDailyScheduler_();
  assert.equal(first.ok, true);
  assert.equal(first.activation_state, 'ACTIVE');
  assert.ok(first.first_expected_date);

  const activations = auditRows(context, 'SCHEDULER_ACTIVATED');
  assert.equal(activations.length, 1, 'one durable activation boundary');
  const payload = JSON.parse(activations[0].after_redacted);
  assert.equal(payload.handler, HANDLER);
  assert.equal(payload.time_zone, TIME_ZONE);
  assert.equal(payload.hour, 9);
  assert.equal(payload.trigger_id, 'created-trigger');
  assert.equal(payload.first_expected_date, first.first_expected_date);
  assert.equal(activations[0].entity_type, 'SCHEDULER');

  const second = context.installDailyScheduler_();
  assert.equal(second.already_installed, true);
  assert.equal(auditRows(context, 'SCHEDULER_ACTIVATED').length, 1,
    'an idempotent install records no duplicate activation');
  assert.equal(state.newTriggerCalls.length, 1);
});

test('the first expected execution date uses the approved timezone and window', () => {
  const { context } = createRuntime();
  assert.equal(context.schedulerNextExpectedDate_(
    new Date('2026-12-03T08:00:00-05:00'), TIME_ZONE), '2026-12-03');
  assert.equal(context.schedulerNextExpectedDate_(
    new Date('2026-12-03T09:00:00-05:00'), TIME_ZONE), '2026-12-04');
  assert.equal(context.schedulerNextExpectedDate_(
    new Date('2026-12-03T10:00:00-05:00'), TIME_ZONE), '2026-12-04');
  assert.equal(context.schedulerNextExpectedDate_(
    new Date('2026-12-03T23:30:00-05:00'), TIME_ZONE), '2026-12-04');
  assert.equal(context.schedulerNextExpectedDate_(
    new Date('2026-12-04T00:30:00-05:00'), TIME_ZONE), '2026-12-04');
});

test('an activation evidence write failure removes the new trigger', () => {
  const { context, state, ss } = createRuntime();
  const audit = prepareAuditSheet(ss);
  audit.failAt = 1;

  assert.throws(() => context.installDailyScheduler_(),
    /activation evidence could not be recorded; the new trigger was removed/);
  assert.equal(state.triggers.length, 0, 'the compensation removes the trigger');
  assert.equal(auditRows(context, 'SCHEDULER_ACTIVATED').length, 0,
    'no activation boundary is fabricated');
  const activation = context.schedulerActivationState_(
    context.getRows_('AuditLog'), context.schedulerInstallationState_()
  );
  assert.equal(activation.state, 'NOT_ACTIVATED');
});

test('removal records a deactivation boundary and excludes the disabled interval', () => {
  const { context, state } = createRuntime();
  context.installDailyScheduler_();
  const removal = context.removeDailyScheduler_();
  assert.equal(removal.ok, true);
  assert.equal(removal.removed, 1);
  assert.equal(removal.activation_state, 'DEACTIVATED');
  assert.equal(state.triggers.length, 0);

  const deactivations = auditRows(context, 'SCHEDULER_DEACTIVATED');
  assert.equal(deactivations.length, 1);
  const payload = JSON.parse(deactivations[0].after_redacted);
  assert.ok(payload.effective_date);
  assert.equal(payload.removed_triggers, 1);

  const activation = context.schedulerActivationState_(
    context.getRows_('AuditLog'), context.schedulerInstallationState_()
  );
  assert.equal(activation.state, 'DEACTIVATED');
  assert.equal(activation.intervals.length, 1);
  assert.ok(activation.intervals[0].end, 'the interval is closed');

  context.removeDailyScheduler_();
  assert.equal(auditRows(context, 'SCHEDULER_DEACTIVATED').length, 1,
    'a repeated removal records no duplicate deactivation');
});

test('reinstallation after removal keeps prior evidence and opens a new boundary', () => {
  const { context } = createRuntime();
  context.installDailyScheduler_();
  context.removeDailyScheduler_();
  const reinstall = context.installDailyScheduler_();
  assert.equal(reinstall.ok, true);
  assert.equal(reinstall.activation_state, 'ACTIVE');
  assert.equal(auditRows(context, 'SCHEDULER_ACTIVATED').length, 2);
  assert.equal(auditRows(context, 'SCHEDULER_DEACTIVATED').length, 1);

  const activation = context.schedulerActivationState_(
    context.getRows_('AuditLog'), context.schedulerInstallationState_()
  );
  assert.equal(activation.state, 'ACTIVE');
  assert.equal(activation.intervals.length, 2);
  assert.ok(activation.intervals[0].end, 'the prior interval remains closed history');
  assert.equal(activation.intervals[1].end, '', 'the reinstall interval is open');
});

test('removal reports a review-required state when duplicate evidence remains', () => {
  const { context, state } = createRuntime();
  context.installDailyScheduler_();
  const activationRow = context.getRows_('AuditLog')
    .find(row => row.action === 'SCHEDULER_ACTIVATED');
  context.appendAuditEntriesUnderLock_([{
    ...activationRow, audit_id: '',
  }]);

  const removal = context.removeDailyScheduler_();
  assert.equal(removal.ok, true);
  assert.equal(removal.removed, 1);
  assert.equal(state.triggers.length, 0);
  assert.equal(removal.activation_state, 'INCONSISTENT',
    'the result does not imply a settled deactivation');
  assert.equal(removal.review_required, true);
  assert.ok(removal.warnings.some(warning => warning.includes('requires review')));
});

test('a failed deactivation write can be retried after the trigger is gone', () => {
  const { context, state, ss } = createRuntime();
  context.installDailyScheduler_();
  const audit = ss.getSheetByName('AuditLog');
  audit.writeCount = 0;
  audit.failAt = 1; // the deactivation append fails after the trigger is deleted

  assert.throws(() => context.removeDailyScheduler_(), /deactivation evidence/);
  assert.equal(state.triggers.length, 0, 'the trigger is removed first');
  assert.equal(auditRows(context, 'SCHEDULER_DEACTIVATED').length, 0);

  audit.writeCount = 0;
  audit.failAt = 0;
  const retried = context.removeDailyScheduler_();
  assert.equal(retried.ok, true);
  assert.equal(retried.removed, 0);
  assert.equal(retried.activation_state, 'DEACTIVATED');
  assert.equal(auditRows(context, 'SCHEDULER_DEACTIVATED').length, 1,
    'the retry closes the interval without a trigger');
});

test('pre-existing duplicate app triggers are reported, never multiplied', () => {
  const existing = [
    makeTrigger({ handler: HANDLER, uniqueId: 'one' }),
    makeTrigger({ handler: HANDLER, uniqueId: 'two' }),
  ];
  const { context, state } = createRuntime({ existing });
  const result = context.installDailyScheduler_();

  // Duplicate app triggers are never multiplied, and they are not silently
  // adopted as a healthy installation: the activation state is review-required.
  assert.equal(result.ok, false);
  assert.equal(result.installed, true);
  assert.equal(result.already_installed, false);
  assert.equal(result.trigger_count, 2);
  assert.equal(result.activation_state, 'SCHEDULER_CONFLICT');
  assert.equal(result.review_required, true);
  assert.equal(state.newTriggerCalls.length, 0);
  assert.equal(state.triggers.length, 2);
});

test('unrelated triggers neither block installation nor get deleted', () => {
  const existing = [
    makeTrigger({ handler: 'onEdit', eventType: 'ON_EDIT', uniqueId: 'unrelated-1' }),
    makeTrigger({ handler: 'someOtherJob', uniqueId: 'unrelated-2' }),
  ];
  const { context, state } = createRuntime({ existing });
  const result = context.installDailyScheduler_();

  assert.equal(result.installed, true);
  assert.equal(state.triggers.length, 3);
  assert.equal(state.deleted.length, 0);
  assert.ok(state.triggers.some(trigger => trigger.getHandlerFunction() === 'onEdit'));
  assert.ok(state.triggers.some(trigger => trigger.getHandlerFunction() === 'someOtherJob'));
});

test('installs the exact handler name and the approved timezone', () => {
  const { context, state } = createRuntime();
  context.installDailyScheduler_();
  assert.equal(state.newTriggerCalls[0], HANDLER);
  assert.equal(state.builders[0].timezone, TIME_ZONE);
});

test('a resolved timezone from the script time zone is accepted', () => {
  const { context, state } = createRuntime({ timeZone: null });
  const result = context.installDailyScheduler_();
  assert.equal(result.installed, true);
  assert.equal(state.builders[0].timezone, TIME_ZONE);
});

// ---------------------------------------------------------------------------
// Authorization and configuration refusals
// ---------------------------------------------------------------------------

test('a non-owner cannot install or remove a trigger', () => {
  const activeIntruder = createRuntime({ active: 'intruder@example.test' });
  assert.throws(() => activeIntruder.context.installDailyScheduler_(), /Access denied/);
  assert.equal(activeIntruder.state.inspectionCount, 0, 'authorization precedes ScriptApp');
  assert.equal(activeIntruder.state.newTriggerCalls.length, 0);

  const effectiveIntruder = createRuntime({ effective: 'intruder@example.test' });
  assert.throws(() => effectiveIntruder.context.installDailyScheduler_(), /Access denied/);

  const effectiveOnly = createRuntime({ active: 'intruder@example.test', effective: OWNER });
  assert.throws(() => effectiveOnly.context.installDailyScheduler_(), /Access denied/,
    'an effective owner without an active owner is not sufficient');

  const removeNonOwner = createRuntime({
    active: 'intruder@example.test',
    existing: [makeTrigger({ handler: HANDLER })],
  });
  assert.throws(() => removeNonOwner.context.removeDailyScheduler_(), /Access denied/);
  assert.equal(removeNonOwner.state.deleted.length, 0);
});

test('an unapproved environment refuses installation', () => {
  const { context, state } = createRuntime({ environment: 'PROD' });
  assert.throws(() => context.installDailyScheduler_(), /not approved/);
  assert.equal(state.newTriggerCalls.length, 0);
  assert.equal(state.triggers.length, 0);
});

test('a different configured timezone is a configuration conflict', () => {
  const { context, state } = createRuntime({ timeZone: 'America/Chicago' });
  assert.throws(() => context.installDailyScheduler_(), /configuration conflict/);
  assert.equal(state.newTriggerCalls.length, 0);
});

test('no usable timezone is a configuration conflict', () => {
  const { context, state } = createRuntime({ timeZone: null, scriptTimeZone: '' });
  assert.throws(() => context.installDailyScheduler_(), /configuration conflict/);
  assert.equal(state.newTriggerCalls.length, 0);
});

test('live-delivery Script Properties refuse installation', () => {
  for (const key of ['LIVE_SEND_ENABLED', 'EMAIL_ENABLED', 'FEE_AUTO_POST_ENABLED']) {
    const { context, state } = createRuntime({ properties: { [key]: 'true' } });
    assert.throws(() => context.installDailyScheduler_(),
      /Live delivery and automatic fees are disabled/);
    assert.equal(state.newTriggerCalls.length, 0, `${key} must not create a trigger`);
  }
});

test('inconsistent SMS flags refuse installation (PD-40)', () => {
  // SMS_ENABLED=true with no SMS mode is a contradiction of the DISABLED SMS
  // mode and fails closed, but through the SMS consistency gate, not the email
  // live-delivery gate.
  const { context, state } = createRuntime({ properties: { SMS_ENABLED: 'true' } });
  assert.throws(() => context.installDailyScheduler_(),
    /SMS delivery flags are inconsistent/);
  assert.equal(state.newTriggerCalls.length, 0, 'inconsistent SMS flags must not create a trigger');
});

test('a valid SMS TEST configuration keeps the dry-run trigger safe', () => {
  const { context, state } = createRuntime({
    properties: {
      SMS_SEND_MODE: 'TEST', SMS_ENABLED: 'true', SMS_LIVE_SEND_ENABLED: 'false',
      SMS_DRY_RUN_DEFAULT: 'true', SMS_KILL_SWITCH: 'false',
    },
  });
  const result = context.installDailyScheduler_();
  assert.equal(result.ok, true);
  assert.equal(result.installed, true);
  assert.equal(state.newTriggerCalls.length, 1);
});

test('a live-delivery Settings row refuses installation', () => {
  const { context, state } = createRuntime({
    settingsRows: [['LIVE_SEND_ENABLED', 'true']],
  });
  assert.throws(() => context.installDailyScheduler_(), /configuration conflict/);
  assert.equal(state.newTriggerCalls.length, 0);
});

test('a non-clock trigger on the app handler is a configuration conflict', () => {
  const existing = [makeTrigger({ handler: HANDLER, eventType: 'ON_EDIT' })];
  const { context, state } = createRuntime({ existing });
  assert.throws(() => context.installDailyScheduler_(), /configuration conflict/);
  assert.equal(state.newTriggerCalls.length, 0);
  assert.equal(state.triggers.length, 1);
  assert.equal(state.deleted.length, 0);
});

// ---------------------------------------------------------------------------
// Removal
// ---------------------------------------------------------------------------

test('removal deletes only the application handler and preserves unrelated triggers', () => {
  const existing = [
    makeTrigger({ handler: HANDLER, uniqueId: 'ours-clock' }),
    makeTrigger({ handler: HANDLER, eventType: 'ON_EDIT', uniqueId: 'ours-edit' }),
    makeTrigger({ handler: 'onEdit', eventType: 'ON_EDIT', uniqueId: 'unrelated-edit' }),
    makeTrigger({ handler: 'otherJob', uniqueId: 'unrelated-clock' }),
  ];
  const { context, state, log } = createRuntime({ existing });
  const result = context.removeDailyScheduler_();

  assert.equal(result.ok, true);
  assert.equal(result.removed, 2);
  assert.equal(result.already_absent, false);
  assert.equal(state.triggers.length, 2);
  assert.ok(state.triggers.every(trigger => trigger.getHandlerFunction() !== HANDLER));
  assert.ok(log.some(line => line.includes('removal complete')));
});

test('repeated removal is safe and reports an already-absent scheduler', () => {
  const { context, state } = createRuntime({ existing: [makeTrigger({ handler: HANDLER })] });
  assert.equal(context.removeDailyScheduler_().removed, 1);
  const second = context.removeDailyScheduler_();
  assert.equal(second.ok, true);
  assert.equal(second.removed, 0);
  assert.equal(second.already_absent, true);
  assert.equal(state.triggers.length, 0);
});

test('removal is allowed in PROD so an accidental trigger can be deactivated', () => {
  const { context, state } = createRuntime({
    environment: 'PROD', existing: [makeTrigger({ handler: HANDLER })],
  });
  assert.equal(context.removeDailyScheduler_().removed, 1);
  assert.equal(state.triggers.length, 0);
});

test('a removal failure is reported and leaves the trigger in place', () => {
  const { context, state } = createRuntime({
    failDelete: true, existing: [makeTrigger({ handler: HANDLER })],
  });
  assert.throws(() => context.removeDailyScheduler_(), /Scheduler removal failed/);
  assert.equal(state.triggers.length, 1);
});

// ---------------------------------------------------------------------------
// Failure handling
// ---------------------------------------------------------------------------

test('a trigger-creation failure is reported and leaves no partial trigger', () => {
  const { context, state, log } = createRuntime({ failCreate: true });
  assert.throws(() => context.installDailyScheduler_(), /Scheduler installation failed/);
  assert.equal(state.triggers.length, 0);
  assert.ok(log.some(line => line.includes('installation failed')));
});

test('a trigger-inspection failure is reported before any creation', () => {
  const { context, state } = createRuntime({ failInspect: true });
  assert.throws(() => context.installDailyScheduler_(), /inspection failed/);
  assert.equal(state.newTriggerCalls.length, 0);
});

// ---------------------------------------------------------------------------
// Boundaries: no RPC surface, no automatic install, no provider path
// ---------------------------------------------------------------------------

test('ScriptApp is referenced only by the trigger-management module', () => {
  const offenders = allSourceFiles().filter(path =>
    readFileSync(join(root, path), 'utf8').includes('ScriptApp') &&
    path !== join('src', 'notifications', 'TriggerInstaller.gs'));
  assert.deepEqual(offenders, []);
});

test('the installer and dispatcher remain private and have no public wrapper', () => {
  const installer = readFileSync(join(root, 'src/notifications/TriggerInstaller.gs'), 'utf8');
  for (const name of ['installDailyScheduler_', 'removeDailyScheduler_']) {
    assert.equal(countOf(installer, `function ${name}(`), 1);
    assert.equal(countOf(installer, `function ${name.slice(0, -1)}(`), 0,
      `${name} must not have a public twin`);
  }
  const dispatcher = readFileSync(join(root, 'src/notifications/Dispatcher.gs'), 'utf8');
  assert.equal(countOf(dispatcher, 'function dailyDispatcher_('), 1);
  assert.equal(countOf(dispatcher, 'function dailyDispatcher('), 0);

  for (const path of allSourceFiles()) {
    const source = readFileSync(join(root, path), 'utf8');
    assert.equal(/google\.script\.run\s*[.(]/.test(source), false,
      `${path} must not define or call an RPC surface`);
    if (path !== join('src', 'notifications', 'TriggerInstaller.gs')) {
      assert.equal(source.includes('installDailyScheduler_'), false, path);
      assert.equal(source.includes('removeDailyScheduler_'), false, path);
      assert.equal(source.includes('newTrigger'), false, path);
    }
  }
});

test('no deployment, startup hook or page load installs a trigger', () => {
  const code = readFileSync(join(root, 'src/Code.gs'), 'utf8');
  assert.equal(code.includes('installDailyScheduler_'), false);
  assert.equal(code.includes('ScriptApp'), false);
  const ui = readFileSync(join(root, 'src/ui/Index.html'), 'utf8');
  for (const forbidden of ['installDailyScheduler_', 'removeDailyScheduler_',
    'dailyDispatcher_', 'ScriptApp', 'newTrigger']) {
    assert.equal(ui.includes(forbidden), false, `the UI must not reference ${forbidden}`);
  }
  for (const path of allSourceFiles()) {
    const source = readFileSync(join(root, path), 'utf8');
    assert.equal(/function\s+(onOpen|onInstall|onEdit)\s*\(/.test(source), false,
      `${path} must not define an automatic startup or edit hook`);
  }

  const { context, state } = createRuntime();
  assert.equal(state.inspectionCount, 0);
  assert.equal(state.newTriggerCalls.length, 0);
  context.getHealth();
  assert.equal(state.inspectionCount, 0, 'loading and serving the app touches no trigger');
  assert.equal(state.newTriggerCalls.length, 0);
});

test('the trigger module contains no provider or automatic fee path', () => {
  const installer = readFileSync(join(root, 'src/notifications/TriggerInstaller.gs'), 'utf8');
  for (const forbidden of ['MailApp', 'GmailApp', 'UrlFetchApp', 'sendNotification',
    'appendRows_', 'approveLateFee_', 'recordPayment_']) {
    assert.equal(installer.includes(forbidden), false,
      `trigger management must not reference ${forbidden}`);
  }
});

test('the manifest adds only the trigger-management scope', () => {
  const manifest = JSON.parse(readFileSync(join(root, 'src/appsscript.json'), 'utf8'));
  assert.equal(manifest.timeZone, TIME_ZONE);
  assert.deepEqual(manifest.oauthScopes.slice().sort(), [
    'https://www.googleapis.com/auth/drive.file',
    'https://www.googleapis.com/auth/script.locale',
    'https://www.googleapis.com/auth/script.scriptapp',
    'https://www.googleapis.com/auth/script.send_mail',
    'https://www.googleapis.com/auth/spreadsheets',
    'https://www.googleapis.com/auth/userinfo.email',
  ]);
  assert.equal(manifest.webapp.access, 'MYSELF');
  assert.equal(manifest.webapp.executeAs, 'USER_DEPLOYING');
  assert.equal(manifest.executionApi, undefined,
    'the API-executable surface is not enabled in the committed manifest');
});

// ---------------------------------------------------------------------------
// Read-only installation state used by scheduler health reporting
// ---------------------------------------------------------------------------

test('installation state installs nothing and reports absent, installed and conflicting', () => {
  const empty = createRuntime();
  const absent = empty.context.schedulerInstallationState_();
  assert.equal(absent.installed, false);
  assert.equal(absent.handler, HANDLER);
  assert.equal(absent.trigger_count, 0);
  assert.equal(empty.state.newTriggerCalls.length, 0, 'state inspection installs nothing');
  assert.equal(empty.state.triggers.length, 0);

  const installed = createRuntime({ existing: [makeTrigger({ handler: HANDLER })] });
  const one = installed.context.schedulerInstallationState_();
  assert.equal(one.installed, true);
  assert.equal(one.compatible, true);
  assert.equal(one.conflict, false);
  assert.equal(one.trigger_count, 1);

  const duplicate = createRuntime({ existing: [
    makeTrigger({ handler: HANDLER, uniqueId: 'a' }),
    makeTrigger({ handler: HANDLER, uniqueId: 'b' }),
  ] });
  const two = duplicate.context.schedulerInstallationState_();
  assert.equal(two.installed, true);
  assert.equal(two.trigger_count, 2);
  assert.equal(two.conflict, true);

  const nonClock = createRuntime({ existing: [
    makeTrigger({ handler: HANDLER, eventType: 'ON_EDIT' }),
  ] });
  const conflict = nonClock.context.schedulerInstallationState_();
  assert.equal(conflict.installed, true);
  assert.equal(conflict.compatible, false);
  assert.equal(conflict.conflict, true);
});

test('installation state fails closed when trigger inspection is unavailable', () => {
  const { context, state } = createRuntime({ failInspect: true });
  const reported = context.schedulerInstallationState_();
  assert.equal(reported.installed, false);
  assert.equal(reported.trigger_count, 0);
  assert.equal(reported.inspection_failed, true);
  assert.equal(state.newTriggerCalls.length, 0);
  const activation = context.schedulerActivationState_([], reported);
  assert.equal(activation.state, 'ACTIVATION_UNVERIFIABLE',
    'an unreadable trigger list is not evidence that no trigger exists');
  assert.equal(activation.review_required, true);
  assert.equal(activation.dispatch_blocked, true);
});

test('the installed handler is the dual-channel orchestrator, not email-only', () => {
  const { context, state } = createRuntime();
  assert.equal(typeof context.dispatchScheduledChannels_, 'function');
  assert.equal(typeof context.dailyDispatcher_, 'function');

  const installer = readFileSync(join(root, 'src/notifications/TriggerInstaller.gs'), 'utf8');
  assert.ok(installer.includes("SCHEDULER_HANDLER_ = 'dispatchScheduledChannels_'"),
    'the trigger must invoke the dual-channel orchestrator');
  assert.equal(installer.includes("SCHEDULER_HANDLER_ = 'dailyDispatcher_'"), false,
    'the trigger must not invoke the email-only entrypoint');

  context.installDailyScheduler_();
  assert.deepEqual(Array.from(state.newTriggerCalls), [HANDLER]);
});
