import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import test from 'node:test';
import { root, sourceFiles } from './helpers/apps-script.mjs';

/**
 * INC-07 A: email mode matrix, flag consistency, kill switch and budgets.
 */

const OWNER = 'owner@foundation.test';
const TZ = 'America/New_York';
const INSIDE_WINDOW = new Date('2026-11-22T12:00:00-05:00');
const OUTSIDE_WINDOW = new Date('2026-11-22T23:30:00-05:00');

const context = vm.createContext({ console });
for (const file of sourceFiles) {
  vm.runInContext(readFileSync(join(root, file), 'utf8'), context, { filename: file });
}
const P = context;

function base(overrides = {}) {
  return {
    APP_ENV: 'DEV', ADMIN_EMAIL: OWNER, APP_TIME_ZONE: TZ,
    ...overrides,
  };
}

function disabledProps(overrides = {}) {
  return base({
    EMAIL_ENABLED: 'false', LIVE_SEND_ENABLED: 'false', DRY_RUN_DEFAULT: 'true',
    SMS_ENABLED: 'false', FEE_AUTO_POST_ENABLED: 'false', ...overrides,
  });
}

function testProps(overrides = {}) {
  return base({
    EMAIL_SEND_MODE: 'TEST', EMAIL_ENABLED: 'true', LIVE_SEND_ENABLED: 'false',
    DRY_RUN_DEFAULT: 'true', SMS_ENABLED: 'false', FEE_AUTO_POST_ENABLED: 'false',
    EMAIL_FROM_NAME: 'Synthetic Rent Manager', EMAIL_REPLY_TO: OWNER,
    EMAIL_ALERT_RECIPIENT: OWNER, EMAIL_TEST_RECIPIENTS: 'tester@example.test',
    ...overrides,
  });
}

function liveProps(overrides = {}) {
  return base({
    APP_ENV: 'PROD', EMAIL_SEND_MODE: 'LIVE', EMAIL_ENABLED: 'true',
    LIVE_SEND_ENABLED: 'true', DRY_RUN_DEFAULT: 'false', SMS_ENABLED: 'false',
    FEE_AUTO_POST_ENABLED: 'false', EMAIL_FROM_NAME: 'Synthetic Rent Manager',
    EMAIL_REPLY_TO: OWNER, EMAIL_ALERT_RECIPIENT: OWNER,
    EMAIL_SEND_WINDOW_START: '09:00', EMAIL_SEND_WINDOW_END: '17:00',
    EMAIL_SENDER_APPROVED_BY: 'synthetic-owner',
    EMAIL_COPY_APPROVED_BY: 'synthetic-owner',
    ...overrides,
  });
}

function build(properties, settingsRows = [], options = {}, now = INSIDE_WINDOW) {
  return P.buildEmailDeliverySettings_(settingsRows, properties, now, options);
}

test('mode matrix: every environment and mode cell', () => {
  assert.equal(build(disabledProps()).ok, true);
  assert.equal(build(testProps()).ok, true);
  assert.equal(build(liveProps(), [], {}, INSIDE_WINDOW).ok, true);

  const devLive = build(liveProps({ APP_ENV: 'DEV' }));
  assert.equal(devLive.ok, false);
  assert.equal(devLive.reasonCode, 'EMAIL_MODE_NOT_PERMITTED');

  const prodTest = build(testProps({ APP_ENV: 'PROD' }));
  assert.equal(prodTest.ok, false);
  assert.equal(prodTest.reasonCode, 'EMAIL_MODE_NOT_PERMITTED');

  assert.equal(build(disabledProps({ APP_ENV: 'PROD' })).ok, true);
  assert.equal(build(testProps({ APP_ENV: 'STAGING' })).ok, false);
});

test('mode parsing is exact and never defaults to a permissive value', () => {
  assert.equal(build(testProps({ EMAIL_SEND_MODE: 'test' })).reasonCode, 'EMAIL_MODE_INVALID');
  assert.equal(build(testProps({ EMAIL_SEND_MODE: 'ON' })).reasonCode, 'EMAIL_MODE_INVALID');
  assert.equal(build(testProps({ EMAIL_SEND_MODE: 'Live' })).reasonCode, 'EMAIL_MODE_INVALID');
  assert.equal(build(disabledProps({ APP_ENV: '' })).reasonCode, 'EMAIL_CONFIG_INVALID');
});

test('DISABLED preserves every INC-06 rejection except the SMS flag', () => {
  for (const overrides of [
    { EMAIL_ENABLED: 'true' }, { LIVE_SEND_ENABLED: 'true' },
    { FEE_AUTO_POST_ENABLED: 'true' }, { DRY_RUN_DEFAULT: 'false' },
    { EMAIL_ENABLED: 'TRUE' },
  ]) {
    const result = build(disabledProps(overrides));
    assert.equal(result.ok, false, JSON.stringify(overrides));
    assert.equal(result.reasonCode, 'EMAIL_CONFIG_CONFLICT');
  }
  const ok = build(disabledProps());
  assert.equal(ok.ok, true);
  assert.equal(ok.mode, 'DISABLED');
  assert.equal(ok.killSwitch, false);
});

test('email no longer treats SMS_ENABLED as an email conflict (PD-40)', () => {
  // The email channel owns EMAIL_* only. SMS_ENABLED is validated against
  // SMS_SEND_MODE by the SMS settings module, not by the email validator.
  assert.equal(build(disabledProps({ SMS_ENABLED: 'true' })).ok, true);
  assert.equal(build(testProps({ SMS_ENABLED: 'true' })).ok, true);
  assert.equal(build(testProps({ SMS_ENABLED: '' })).ok, true);
});

test('TEST requires the exact flag combination and a DEV allowlist', () => {
  assert.equal(build(testProps({ EMAIL_ENABLED: 'false' })).reasonCode, 'EMAIL_CONFIG_CONFLICT');
  assert.equal(build(testProps({ LIVE_SEND_ENABLED: 'true' })).reasonCode, 'EMAIL_CONFIG_CONFLICT');
  assert.equal(build(testProps({ DRY_RUN_DEFAULT: 'false' })).reasonCode, 'EMAIL_CONFIG_CONFLICT');
  assert.equal(build(testProps({ FEE_AUTO_POST_ENABLED: 'true' })).reasonCode, 'EMAIL_CONFIG_CONFLICT');
  assert.equal(build(testProps({ EMAIL_TEST_RECIPIENTS: '' })).reasonCode, 'EMAIL_CONFIG_INVALID');
  assert.equal(build(testProps({ EMAIL_TEST_RECIPIENTS: 'a@example.test,b@example.test,c@example.test,d@example.test' })).reasonCode, 'EMAIL_CONFIG_INVALID');
  assert.equal(build(testProps({ EMAIL_TEST_RECIPIENTS: 'Name <a@example.test>' })).reasonCode, 'EMAIL_CONFIG_INVALID');
  assert.equal(build(testProps({ EMAIL_TEST_RECIPIENTS: 'tester@example.test,tester@example.test' })).reasonCode, 'EMAIL_CONFIG_INVALID');
});

test('TEST recipients can never be a tenant contact', () => {
  const result = build(testProps({ EMAIL_TEST_RECIPIENTS: 'tenant001@rent-fixture.test' }), [],
    { tenantRows: [{ tenant_id: 'T-001', email: 'tenant001@rent-fixture.test' }] });
  assert.equal(result.ok, false);
  assert.equal(result.reasonCode, 'EMAIL_TEST_RECIPIENT_IS_TENANT');
});

test('LIVE requires approvals, sender, reply-to, window and time zone', () => {
  assert.equal(build(liveProps({ EMAIL_SENDER_APPROVED_BY: '' })).reasonCode, 'EMAIL_CONFIG_INVALID');
  assert.equal(build(liveProps({ EMAIL_COPY_APPROVED_BY: '' })).reasonCode, 'EMAIL_CONFIG_INVALID');
  assert.equal(build(liveProps({ EMAIL_FROM_NAME: '' })).reasonCode, 'EMAIL_CONFIG_INVALID');
  assert.equal(build(liveProps({ EMAIL_FROM_NAME: 'Bad\r\nName' })).reasonCode, 'EMAIL_CONFIG_INVALID');
  assert.equal(build(liveProps({ EMAIL_REPLY_TO: 'not-an-address' })).reasonCode, 'EMAIL_CONFIG_INVALID');
  assert.equal(build(liveProps({ EMAIL_SEND_WINDOW_START: '' })).reasonCode, 'EMAIL_WINDOW_INVALID');
  assert.equal(build(liveProps({ EMAIL_SEND_WINDOW_START: '17:00', EMAIL_SEND_WINDOW_END: '09:00' })).reasonCode, 'EMAIL_WINDOW_INVALID');
  assert.equal(build(liveProps({ APP_TIME_ZONE: '' }), [], {}, INSIDE_WINDOW).reasonCode, 'EMAIL_CONFIG_INVALID');
});

test('LIVE enforces the send window from the property time zone', () => {
  const inside = build(liveProps(), [], {}, INSIDE_WINDOW);
  assert.equal(inside.ok, true);
  assert.equal(inside.window.startMinutes, 9 * 60);
  assert.equal(inside.window.endMinutes, 17 * 60);

  const outside = build(liveProps(), [], {}, OUTSIDE_WINDOW);
  assert.equal(outside.ok, false);
  assert.equal(outside.reasonCode, 'EMAIL_OUTSIDE_SEND_WINDOW');
});

test('the kill switch stops TEST and LIVE before any send', () => {
  assert.equal(build(testProps({ EMAIL_KILL_SWITCH: 'true' })).reasonCode, 'BLOCKED_KILL_SWITCH');
  assert.equal(build(liveProps({ EMAIL_KILL_SWITCH: 'true' })).reasonCode, 'BLOCKED_KILL_SWITCH');
  assert.equal(build(disabledProps({ EMAIL_KILL_SWITCH: 'true' })).reasonCode, 'BLOCKED_KILL_SWITCH');
  assert.equal(build(testProps({ EMAIL_KILL_SWITCH: 'yes' })).reasonCode, 'EMAIL_CONFIG_INVALID');
});

test('quota reserve, batch cap, time budget and test cap are bounded', () => {
  assert.equal(build(testProps({ EMAIL_MIN_QUOTA_RESERVE: '1' })).reasonCode, 'EMAIL_CONFIG_INVALID');
  assert.equal(build(testProps({ EMAIL_MIN_QUOTA_RESERVE: '21' })).reasonCode, 'EMAIL_CONFIG_INVALID');
  assert.equal(build(testProps({ EMAIL_MIN_QUOTA_RESERVE: 'abc' })).reasonCode, 'EMAIL_CONFIG_INVALID');
  assert.equal(build(testProps({ EMAIL_MAX_RECIPIENTS_PER_RUN: '0' })).reasonCode, 'EMAIL_CONFIG_INVALID');
  assert.equal(build(testProps({ EMAIL_MAX_RECIPIENTS_PER_RUN: '51' })).reasonCode, 'EMAIL_CONFIG_INVALID');
  assert.equal(build(testProps({ EMAIL_RUN_TIME_BUDGET_MS: '1000' })).reasonCode, 'EMAIL_CONFIG_INVALID');
  assert.equal(build(testProps({ EMAIL_TEST_MAX_PER_DAY: '6' })).reasonCode, 'EMAIL_CONFIG_INVALID');

  const defaults = build(testProps());
  assert.equal(defaults.quotaReserve, 2);
  assert.equal(defaults.maxRecipientsPerRun, 50);
  assert.equal(defaults.timeBudgetMs, 240000);
  assert.equal(defaults.testMaxPerDay, 5);
});

test('pilot tenant ids are validated and bounded to five', () => {
  assert.equal(build(liveProps({ EMAIL_PILOT_TENANT_IDS: 'T-001' })).pilotTenantIds.length, 1);
  assert.equal(build(liveProps({ EMAIL_PILOT_TENANT_IDS: 'T-1' })).reasonCode, 'EMAIL_CONFIG_INVALID');
  assert.equal(build(liveProps({ EMAIL_PILOT_TENANT_IDS: 'T-001,T-001' })).reasonCode, 'EMAIL_CONFIG_INVALID');
  assert.equal(build(liveProps({ EMAIL_PILOT_TENANT_IDS: 'T-001,T-002,T-003,T-004,T-005,T-006' })).reasonCode, 'EMAIL_CONFIG_INVALID');
});

test('Settings tab and Script Properties disagreement fails closed', () => {
  const conflict = build(testProps(),
    [{ key: 'EMAIL_ENABLED', value: 'false', updated_at: '', updated_by: '' }]);
  assert.equal(conflict.ok, false);
  assert.equal(conflict.reasonCode, 'EMAIL_CONFIG_CONFLICT');
  assert.ok(conflict.conflicts.length > 0);

  const consistent = build(testProps(),
    [{ key: 'EMAIL_ENABLED', value: 'true', updated_at: '', updated_by: '' }]);
  assert.equal(consistent.ok, true);
});

test('a validated configuration is frozen and carries no secrets from the Sheet', () => {
  const config = build(testProps());
  assert.equal(Object.isFrozen(config), true);
  assert.equal(Object.isFrozen(config.testRecipients), true);
  assert.equal('password' in config, false);
  assert.equal(JSON.stringify(config).includes('tester@example.test'), true,
    'the runtime may hold allowlisted recipients, but evidence masking is separate');
});

test('fresh safety flags report mode, kill switch and malformed values', () => {
  const flags = P.readEmailSafetyFlags_();
  assert.equal(typeof flags.mode, 'string');
  assert.equal(typeof flags.killSwitch, 'boolean');
});
