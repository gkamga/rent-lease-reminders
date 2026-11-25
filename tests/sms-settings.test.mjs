import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import test from 'node:test';
import { root, sourceFiles } from './helpers/apps-script.mjs';

/**
 * INC-08 Step 1: SMS mode matrix, flag consistency, independent kill switch,
 * caps/budget, brand class, inbound-sync configuration and additive health.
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
  return { APP_ENV: 'DEV', ADMIN_EMAIL: OWNER, APP_TIME_ZONE: TZ, ...overrides };
}

function withCredentials(properties) {
  const result = { ...properties };
  if (result['TWILIO_API_KEY_SID'] === undefined) { result['TWILIO_API_KEY_SID'] = 'test-api-key-sid'; }
  if (result['TWILIO_API_KEY_SECRET'] === undefined) { result['TWILIO_API_KEY_SECRET'] = 'test-api-key-secret'; }
  return result;
}

function smsDisabledProps(overrides = {}) {
  return base({
    SMS_ENABLED: 'false', SMS_LIVE_SEND_ENABLED: 'false', SMS_DRY_RUN_DEFAULT: 'true',
    FEE_AUTO_POST_ENABLED: 'false', ...overrides,
  });
}

function smsTestProps(overrides = {}) {
  return withCredentials(base({
    SMS_SEND_MODE: 'TEST', SMS_ENABLED: 'true', SMS_LIVE_SEND_ENABLED: 'false',
    SMS_DRY_RUN_DEFAULT: 'true', SMS_KILL_SWITCH: 'false', FEE_AUTO_POST_ENABLED: 'false',
    SMS_TEST_RECIPIENTS: '+14785550101',
    TWILIO_ACCOUNT_SID: 'test-account',
    TWILIO_MESSAGING_SERVICE_SID: 'test-service',
    ...overrides,
  }));
}

function smsLiveProps(overrides = {}) {
  return withCredentials(base({
    APP_ENV: 'PROD', SMS_SEND_MODE: 'LIVE', SMS_ENABLED: 'true',
    SMS_LIVE_SEND_ENABLED: 'true', SMS_DRY_RUN_DEFAULT: 'false',
    SMS_KILL_SWITCH: 'false', FEE_AUTO_POST_ENABLED: 'false',
    SMS_ALERT_RECIPIENT: OWNER,
    TWILIO_ACCOUNT_SID: 'test-account',
    TWILIO_MESSAGING_SERVICE_SID: 'test-service',
    SMS_SENDER_APPROVED_BY: 'synthetic-owner',
    SMS_COPY_APPROVED_BY: 'synthetic-owner',
    SMS_CAMPAIGN_APPROVED_BY: 'synthetic-owner',
    SMS_BRAND_CLASS: 'LOW_VOLUME_STANDARD',
    SMS_LEGAL_STATUS: 'REGISTERED_ENTITY',
    SMS_EIN_VERIFIED: 'true',
    SMS_EIN_EVIDENCE_REF: 'ein-evidence-2026-11-23',
    SMS_BUSINESS_NAME: 'Synthetic Rent Manager',
    SMS_BRAND_APPROVED_AT: '2026-11-23',
    SMS_REGISTRATION_APPROVED_AT: '2026-11-23',
    SMS_REGISTRATION_REFERENCE: 'SYNTHETIC-REGISTRATION-001',
    SMS_ACCOUNT_BALANCE_USD: '25',
    SMS_ACCOUNT_BALANCE_CHECKED_AT: '2026-11-22T09:00:00-05:00',
    SMS_SEND_WINDOW_START: '09:00',
    SMS_SEND_WINDOW_END: '17:00',
    ...overrides,
  }));
}

function build(properties, settingsRows = [], options = {}, now = INSIDE_WINDOW) {
  return P.buildSmsDeliverySettings_(settingsRows, properties, now, options);
}

test('mode matrix: every environment and mode cell', () => {
  assert.equal(build(smsDisabledProps()).ok, true);
  assert.equal(build(smsTestProps()).ok, true);
  assert.equal(build(smsLiveProps(), [], {}, INSIDE_WINDOW).ok, true);

  const devLive = build(smsLiveProps({ APP_ENV: 'DEV' }));
  assert.equal(devLive.ok, false);
  assert.equal(devLive.reasonCode, 'SMS_MODE_NOT_PERMITTED');

  const prodTest = build(smsTestProps({ APP_ENV: 'PROD' }));
  assert.equal(prodTest.ok, false);
  assert.equal(prodTest.reasonCode, 'SMS_MODE_NOT_PERMITTED');

  assert.equal(build(smsDisabledProps({ APP_ENV: 'PROD' })).ok, true);
  assert.equal(build(smsTestProps({ APP_ENV: 'STAGING' })).reasonCode, 'SMS_CONFIG_INVALID');
});

test('mode parsing is exact and never defaults to a permissive value', () => {
  assert.equal(build(smsTestProps({ SMS_SEND_MODE: 'test' })).reasonCode, 'SMS_MODE_INVALID');
  assert.equal(build(smsTestProps({ SMS_SEND_MODE: 'ON' })).reasonCode, 'SMS_MODE_INVALID');
  assert.equal(build(smsTestProps({ SMS_SEND_MODE: 'Live' })).reasonCode, 'SMS_MODE_INVALID');
  assert.equal(build(smsDisabledProps({ SMS_SEND_MODE: '' })).ok, true,
    'an empty SMS_SEND_MODE resolves to DISABLED');
});

test('DISABLED requires SMS flags to be absent or conservative', () => {
  for (const overrides of [
    { SMS_ENABLED: 'true' }, { SMS_LIVE_SEND_ENABLED: 'true' },
    { SMS_DRY_RUN_DEFAULT: 'false' }, { FEE_AUTO_POST_ENABLED: 'true' },
  ]) {
    const result = build(smsDisabledProps(overrides));
    assert.equal(result.ok, false, JSON.stringify(overrides));
    assert.equal(result.reasonCode, 'SMS_CONFIG_CONFLICT');
  }
  const ok = build(smsDisabledProps());
  assert.equal(ok.ok, true);
  assert.equal(ok.mode, 'DISABLED');
});

test('TEST requires the exact SMS flag combination', () => {
  assert.equal(build(smsTestProps({ SMS_ENABLED: 'false' })).reasonCode, 'SMS_CONFIG_CONFLICT');
  assert.equal(build(smsTestProps({ SMS_LIVE_SEND_ENABLED: 'true' })).reasonCode, 'SMS_CONFIG_CONFLICT');
  assert.equal(build(smsTestProps({ SMS_DRY_RUN_DEFAULT: 'false' })).reasonCode, 'SMS_CONFIG_CONFLICT');
  assert.equal(build(smsTestProps({ FEE_AUTO_POST_ENABLED: 'true' })).reasonCode, 'SMS_CONFIG_CONFLICT');
});

test('LIVE requires the exact SMS flag combination', () => {
  assert.equal(build(smsLiveProps({ SMS_ENABLED: 'false' })).reasonCode, 'SMS_CONFIG_CONFLICT');
  assert.equal(build(smsLiveProps({ SMS_LIVE_SEND_ENABLED: 'false' })).reasonCode, 'SMS_CONFIG_CONFLICT');
  assert.equal(build(smsLiveProps({ SMS_DRY_RUN_DEFAULT: 'true' })).reasonCode, 'SMS_CONFIG_CONFLICT');
});

test('the independent kill switch defaults ON and blocks TEST/LIVE until cleared', () => {
  assert.equal(build(smsTestProps({ SMS_KILL_SWITCH: undefined })).reasonCode, 'BLOCKED_KILL_SWITCH');
  assert.equal(build(smsLiveProps({ SMS_KILL_SWITCH: undefined })).reasonCode, 'BLOCKED_KILL_SWITCH');
  assert.equal(build(smsTestProps({ SMS_KILL_SWITCH: 'true' })).reasonCode, 'BLOCKED_KILL_SWITCH');
  assert.equal(build(smsLiveProps({ SMS_KILL_SWITCH: 'true' })).reasonCode, 'BLOCKED_KILL_SWITCH');
  assert.equal(build(smsTestProps({ SMS_KILL_SWITCH: 'yes' })).reasonCode, 'SMS_CONFIG_INVALID');

  const disabled = build(smsDisabledProps());
  assert.equal(disabled.ok, true, 'DISABLED is unaffected by the kill switch');
  assert.equal(disabled.killSwitch, true, 'the kill switch defaults ON');
  assert.equal(build(smsDisabledProps({ SMS_KILL_SWITCH: 'false' })).killSwitch, false);
});

test('TEST recipients are strict, bounded and never a tenant number', () => {
  assert.equal(build(smsTestProps({ SMS_TEST_RECIPIENTS: '' })).reasonCode, 'SMS_CONFIG_INVALID');
  assert.equal(build(smsTestProps({ SMS_TEST_RECIPIENTS: 'not-a-phone' })).reasonCode, 'SMS_CONFIG_INVALID');
  assert.equal(build(smsTestProps({ SMS_TEST_RECIPIENTS: '+14785550101,+14785550102,+14785550103,+14785550104' })).reasonCode, 'SMS_CONFIG_INVALID');
  assert.equal(build(smsTestProps({ SMS_TEST_RECIPIENTS: '+14785550101,+14785550101' })).reasonCode, 'SMS_CONFIG_INVALID');

  const ok = build(smsTestProps({ SMS_TEST_RECIPIENTS: '+14785550101,+14785550102' }));
  assert.equal(ok.ok, true);
  assert.equal(ok.testRecipients.length, 2);

  const overlap = build(smsTestProps({ SMS_TEST_RECIPIENTS: '+14785550101' }), [],
    { tenantRows: [{ tenant_id: 'T-001', phone_e164: '+14785550101' }] });
  assert.equal(overlap.ok, false);
  assert.equal(overlap.reasonCode, 'SMS_TEST_RECIPIENT_IS_TENANT');
});

test('LIVE requires a valid send window and enforces the property time zone', () => {
  assert.equal(build(smsLiveProps({ SMS_SEND_WINDOW_START: '' })).reasonCode, 'SMS_WINDOW_INVALID');
  assert.equal(build(smsLiveProps({ SMS_SEND_WINDOW_START: '17:00', SMS_SEND_WINDOW_END: '09:00' })).reasonCode, 'SMS_WINDOW_INVALID');
  assert.equal(build(smsLiveProps({ SMS_SEND_WINDOW_START: '25:00' })).reasonCode, 'SMS_WINDOW_INVALID');

  const inside = build(smsLiveProps(), [], {}, INSIDE_WINDOW);
  assert.equal(inside.ok, true);
  assert.equal(inside.window.startMinutes, 9 * 60);
  assert.equal(inside.window.endMinutes, 17 * 60);

  assert.equal(build(smsLiveProps(), [], {}, OUTSIDE_WINDOW).reasonCode, 'SMS_OUTSIDE_SEND_WINDOW');
  assert.equal(build(smsLiveProps({ APP_TIME_ZONE: '' }), [], {}, INSIDE_WINDOW).reasonCode, 'SMS_CONFIG_INVALID');
});

test('per-run, per-day and per-month caps and budget are bounded with safe defaults', () => {
  const defaults = build(smsTestProps());
  assert.equal(defaults.caps.maxRecipientsPerRun, 50);
  assert.equal(defaults.caps.maxSegmentsPerRun, 100);
  assert.equal(defaults.caps.maxRecipientsPerDay, 75);
  assert.equal(defaults.caps.maxSegmentsPerDay, 150);
  assert.equal(defaults.caps.maxSegmentsPerMonth, 450);
  assert.equal(defaults.caps.monthlyBudgetUsd, 15);
  assert.equal(defaults.caps.estimatedCostPerSegmentUsd, 0.015);
  assert.equal(defaults.timeBudgetMs, 240000);
  assert.equal(defaults.inbound.maxPages, 10);
  assert.equal(defaults.inbound.maxRecords, 500);
  assert.equal(defaults.inbound.maxStalenessHours, 72);
  assert.equal(defaults.inbound.overlapHours, 24);
  assert.equal(defaults.inbound.backfillDays, 30);
  assert.equal(defaults.statusSync.max, 100);
  assert.equal(defaults.statusSync.days, 7);

  assert.equal(build(smsTestProps({ SMS_MAX_RECIPIENTS_PER_RUN: '0' })).reasonCode, 'SMS_CONFIG_INVALID');
  assert.equal(build(smsTestProps({ SMS_MAX_RECIPIENTS_PER_RUN: '51' })).reasonCode, 'SMS_CONFIG_INVALID');
  assert.equal(build(smsTestProps({ SMS_MAX_SEGMENTS_PER_RUN: '101' })).reasonCode, 'SMS_CONFIG_INVALID');
  assert.equal(build(smsTestProps({ SMS_MAX_RECIPIENTS_PER_DAY: '76' })).reasonCode, 'SMS_CONFIG_INVALID');
  assert.equal(build(smsTestProps({ SMS_MAX_SEGMENTS_PER_DAY: '151' })).reasonCode, 'SMS_CONFIG_INVALID');
  assert.equal(build(smsTestProps({ SMS_MAX_SEGMENTS_PER_MONTH: '451' })).reasonCode, 'SMS_CONFIG_INVALID');
  assert.equal(build(smsTestProps({ SMS_RUN_TIME_BUDGET_MS: '59999' })).reasonCode, 'SMS_CONFIG_INVALID');
  assert.equal(build(smsTestProps({ SMS_MONTHLY_BUDGET_USD: '0.5' })).reasonCode, 'SMS_CONFIG_INVALID');
  assert.equal(build(smsTestProps({ SMS_MONTHLY_BUDGET_USD: '15.01' })).reasonCode, 'SMS_CONFIG_INVALID');
  assert.equal(build(smsTestProps({ SMS_MONTHLY_BUDGET_USD: '16' })).reasonCode, 'SMS_CONFIG_INVALID');
  assert.equal(build(smsTestProps({ SMS_MONTHLY_BUDGET_USD: 'abc' })).reasonCode, 'SMS_CONFIG_INVALID');
  assert.equal(build(smsTestProps({ SMS_INBOUND_MAX_RECORDS: '49' })).reasonCode, 'SMS_CONFIG_INVALID');
  assert.equal(build(smsTestProps({ SMS_INBOUND_OVERLAP_HOURS: '0' })).reasonCode, 'SMS_CONFIG_INVALID');

  // The approved ceilings are accepted, and lower values stay configurable.
  const atCeiling = build(smsTestProps({
    SMS_MAX_SEGMENTS_PER_RUN: '100',
    SMS_MAX_SEGMENTS_PER_MONTH: '450',
    SMS_MONTHLY_BUDGET_USD: '15',
  }));
  assert.equal(atCeiling.ok, true);
  assert.equal(atCeiling.caps.maxSegmentsPerRun, 100);
  assert.equal(atCeiling.caps.maxSegmentsPerMonth, 450);
  assert.equal(atCeiling.caps.monthlyBudgetUsd, 15);

  const belowCeiling = build(smsTestProps({
    SMS_MAX_SEGMENTS_PER_RUN: '80',
    SMS_MAX_SEGMENTS_PER_MONTH: '300',
    SMS_MONTHLY_BUDGET_USD: '10',
  }));
  assert.equal(belowCeiling.ok, true);
  assert.equal(belowCeiling.caps.maxSegmentsPerRun, 80);
  assert.equal(belowCeiling.caps.maxSegmentsPerMonth, 300);
  assert.equal(belowCeiling.caps.monthlyBudgetUsd, 10);
});

test('the brand-class tree follows the verified EIN/legal-status rules', () => {
  assert.equal(build(smsLiveProps({ SMS_BRAND_CLASS: 'LOW_VOLUME_STANDARD' }), [], {}, INSIDE_WINDOW).ok, true);
  assert.equal(build(smsLiveProps({ SMS_BRAND_CLASS: 'STANDARD' }), [], {}, INSIDE_WINDOW).ok, true);
  assert.equal(build(smsLiveProps({ SMS_BRAND_CLASS: 'SOLE_PROPRIETOR' })).reasonCode, 'SMS_BRAND_CLASS_INCONSISTENT');
  assert.equal(build(smsLiveProps({ SMS_EIN_VERIFIED: 'false' })).reasonCode, 'SMS_BRAND_CLASS_INCONSISTENT');

  assert.equal(build(smsLiveProps({
    SMS_LEGAL_STATUS: 'INDIVIDUAL_SOLE_PROPRIETOR', SMS_EIN_VERIFIED: 'false',
    SMS_BRAND_CLASS: 'SOLE_PROPRIETOR', SMS_EIN_EVIDENCE_REF: '',
  }), [], {}, INSIDE_WINDOW).ok, true);
  assert.equal(build(smsLiveProps({
    SMS_LEGAL_STATUS: 'INDIVIDUAL_SOLE_PROPRIETOR', SMS_EIN_VERIFIED: 'false',
    SMS_BRAND_CLASS: 'LOW_VOLUME_STANDARD',
  })).reasonCode, 'SMS_BRAND_CLASS_INCONSISTENT');

  assert.equal(build(smsLiveProps({
    SMS_LEGAL_STATUS: 'INDIVIDUAL_SOLE_PROPRIETOR', SMS_EIN_VERIFIED: 'true',
    SMS_BRAND_CLASS: 'LOW_VOLUME_STANDARD',
  }), [], {}, INSIDE_WINDOW).ok, true);
  assert.equal(build(smsLiveProps({
    SMS_LEGAL_STATUS: 'INDIVIDUAL_SOLE_PROPRIETOR', SMS_EIN_VERIFIED: 'true',
    SMS_BRAND_CLASS: 'SOLE_PROPRIETOR',
  })).reasonCode, 'SMS_BRAND_CLASS_INCONSISTENT');

  assert.equal(build(smsLiveProps({ SMS_EIN_EVIDENCE_REF: '' })).reasonCode, 'SMS_BRAND_CLASS_INCONSISTENT');
  assert.equal(build(smsLiveProps({ SMS_BRAND_CLASS: '' })).reasonCode, 'SMS_BRAND_CLASS_INCONSISTENT');
});

test('LIVE requires approvals, business identity and brand approval', () => {
  assert.equal(build(smsLiveProps({ SMS_SENDER_APPROVED_BY: '' })).reasonCode, 'SMS_CONFIG_INVALID');
  assert.equal(build(smsLiveProps({ SMS_COPY_APPROVED_BY: '' })).reasonCode, 'SMS_CONFIG_INVALID');
  assert.equal(build(smsLiveProps({ SMS_CAMPAIGN_APPROVED_BY: '' })).reasonCode, 'SMS_CONFIG_INVALID');
  assert.equal(build(smsLiveProps({ SMS_BUSINESS_NAME: '' })).reasonCode, 'SMS_CONFIG_INVALID');
  assert.equal(build(smsLiveProps({ SMS_BRAND_APPROVED_AT: '' })).reasonCode, 'SMS_CONFIG_INVALID');
});

test('LIVE requires enrollment, registration and verified balance evidence', () => {
  assert.equal(build(smsLiveProps({ SMS_REGISTRATION_APPROVED_AT: '' })).reasonCode,
    'SMS_REGISTRATION_NOT_VERIFIED');
  assert.equal(build(smsLiveProps({ SMS_REGISTRATION_APPROVED_AT: 'not-a-date' })).reasonCode,
    'SMS_REGISTRATION_NOT_VERIFIED');
  assert.equal(build(smsLiveProps({ SMS_REGISTRATION_REFERENCE: '' })).reasonCode,
    'SMS_REGISTRATION_NOT_VERIFIED');
  assert.equal(build(smsLiveProps({
    SMS_ENROLLMENT_REQUIRED: 'false', SMS_ENROLLMENT_EXEMPTION_REF: 'exempt-1',
  })).reasonCode, 'SMS_ENROLLMENT_NOT_CONFIRMED');

  assert.equal(build(smsLiveProps({ SMS_ACCOUNT_BALANCE_USD: '' })).reasonCode,
    'SMS_BALANCE_NOT_VERIFIED');
  assert.equal(build(smsLiveProps({ SMS_ACCOUNT_BALANCE_CHECKED_AT: '' })).reasonCode,
    'SMS_BALANCE_NOT_VERIFIED');
  assert.equal(build(smsLiveProps({ SMS_ACCOUNT_BALANCE_CHECKED_AT: 'yesterday' })).reasonCode,
    'SMS_BALANCE_NOT_VERIFIED');
  assert.equal(build(smsLiveProps({ SMS_ACCOUNT_BALANCE_USD: '1' })).reasonCode,
    'SMS_BALANCE_BELOW_MINIMUM');
  assert.equal(build(smsLiveProps({
    SMS_ACCOUNT_BALANCE_CHECKED_AT: '2026-11-20T09:00:00-05:00',
  })).reasonCode, 'SMS_BALANCE_STALE');
  assert.equal(build(smsLiveProps({
    SMS_ACCOUNT_BALANCE_CHECKED_AT: '2027-01-01T00:00:00-05:00',
  })).reasonCode, 'SMS_BALANCE_NOT_VERIFIED', 'a future check time is not fresh evidence');

  const ok = build(smsLiveProps());
  assert.equal(ok.ok, true);
  assert.equal(ok.registrationVerified, true);
  assert.equal(ok.balanceVerified, true);
});

test('TEST and LIVE require credentials; FROM and Messaging Service are exclusive', () => {
  assert.equal(build(smsTestProps({ TWILIO_ACCOUNT_SID: '' })).reasonCode, 'SMS_CONFIG_INVALID');
  assert.equal(build(smsTestProps({ TWILIO_API_KEY_SID: '' })).reasonCode, 'SMS_CONFIG_INVALID');
  assert.equal(build(smsTestProps({ TWILIO_API_KEY_SECRET: '' })).reasonCode, 'SMS_CONFIG_INVALID');
  assert.equal(build(smsTestProps({ TWILIO_MESSAGING_SERVICE_SID: '' })).reasonCode, 'SMS_CONFIG_INVALID');
  assert.equal(build(smsTestProps({ TWILIO_FROM: '+14785550101' })).reasonCode, 'SMS_CONFIG_INVALID');
});

test('country codes, pilot ids and enrollment are validated', () => {
  const defaults = build(smsTestProps());
  assert.equal(defaults.allowedCountryCodes.length, 1);
  assert.equal(defaults.allowedCountryCodes[0], '1');
  assert.equal(defaults.pilotTenantIds.length, 0);
  assert.equal(defaults.enrollmentRequired, true);

  assert.equal(build(smsTestProps({ SMS_ALLOWED_COUNTRY_CODES: '1,44' })).allowedCountryCodes.length, 2);
  assert.equal(build(smsTestProps({ SMS_ALLOWED_COUNTRY_CODES: 'abc' })).reasonCode, 'SMS_CONFIG_INVALID');
  assert.equal(build(smsTestProps({ SMS_ALLOWED_COUNTRY_CODES: '1,1' })).reasonCode, 'SMS_CONFIG_INVALID');
  assert.equal(build(smsTestProps({ SMS_PILOT_TENANT_IDS: 'T-1' })).reasonCode, 'SMS_CONFIG_INVALID');
  assert.equal(build(smsTestProps({ SMS_PILOT_TENANT_IDS: 'T-001,T-001' })).reasonCode, 'SMS_CONFIG_INVALID');
  assert.equal(build(smsTestProps({ SMS_PILOT_TENANT_IDS: 'T-001,T-002,T-003,T-004,T-005,T-006' })).reasonCode, 'SMS_CONFIG_INVALID');
  assert.equal(build(smsTestProps({ SMS_PILOT_TENANT_IDS: 'T-001,T-002' })).pilotTenantIds.length, 2);

  assert.equal(build(smsTestProps({ SMS_ENROLLMENT_REQUIRED: 'false' })).reasonCode, 'SMS_CONFIG_INVALID');
  assert.equal(build(smsTestProps({ SMS_ENROLLMENT_REQUIRED: 'false', SMS_ENROLLMENT_EXEMPTION_REF: 'exempt-lease-v1' })).enrollmentRequired, false);
  assert.equal(build(smsTestProps({ SMS_ENROLLMENT_REQUIRED: 'yes' })).reasonCode, 'SMS_CONFIG_INVALID');
});

test('Settings tab and Script Properties disagreement fails closed', () => {
  const conflict = build(smsTestProps(),
    [{ key: 'SMS_ENABLED', value: 'false', updated_at: '', updated_by: '' }]);
  assert.equal(conflict.ok, false);
  assert.equal(conflict.reasonCode, 'SMS_CONFIG_CONFLICT');

  const consistent = build(smsTestProps(),
    [{ key: 'SMS_ENABLED', value: 'true', updated_at: '', updated_by: '' }]);
  assert.equal(consistent.ok, true);
});

test('a validated configuration is frozen and returns no secret or EIN', () => {
  const testCfg = build(smsTestProps());
  assert.equal(Object.isFrozen(testCfg), true);
  assert.equal(Object.isFrozen(testCfg.testRecipients), true);
  assert.equal(testCfg.credentialsPresent, true);
  const testJson = JSON.stringify(testCfg);
  assert.equal(testJson.includes('test-api-key-secret'), false);
  assert.equal(testJson.includes('test-api-key-sid'), false);
  assert.equal(testJson.includes('test-account'), false);
  assert.equal(testJson.includes('test-service'), false);

  const live = build(smsLiveProps(), [], {}, INSIDE_WINDOW);
  assert.equal(live.einVerified, true);
  assert.equal(live.brandClass, 'LOW_VOLUME_STANDARD');
  assert.equal(JSON.stringify(live).includes('ein-evidence-2026-11-23'), false,
    'the EIN evidence reference is never returned');
});

test('email and SMS compose independently across every mode combination', () => {
  // Both disabled: the INC-06 baseline is authoritative.
  const bothDisabled = P.buildNotificationSettingsForMode_([], smsDisabledProps(), []);
  assert.equal(bothDisabled.ok, true);

  // SMS-only TEST in DEV composes a valid dry-run preview.
  const smsOnly = P.buildNotificationSettingsForMode_([], smsTestProps(), []);
  assert.equal(smsOnly.ok, true);
  assert.equal(smsOnly.dryRunDefault, true);

  // An inconsistent SMS mode still fails the composed preview.
  const smsBad = P.buildNotificationSettingsForMode_([], smsTestProps({ SMS_ENABLED: 'false' }), []);
  assert.equal(smsBad.ok, false);

  // Email DISABLED + SMS TEST accepts SMS_ENABLED=true (no email conflict).
  const emailDisabledSmsTest = P.buildNotificationSettingsForMode_([], {
    APP_ENV: 'DEV', ADMIN_EMAIL: OWNER, APP_TIME_ZONE: TZ,
    EMAIL_ENABLED: 'false', LIVE_SEND_ENABLED: 'false', DRY_RUN_DEFAULT: 'true',
    FEE_AUTO_POST_ENABLED: 'false',
    ...smsTestProps({ APP_ENV: 'DEV', ADMIN_EMAIL: OWNER, APP_TIME_ZONE: TZ }),
  }, []);
  assert.equal(emailDisabledSmsTest.ok, true);
});

test('the preview validates time gates against the injected run clock', () => {
  const minimal = {
    Settings: [], Tenants: [], Leases: [], Charges: [], Payments: [], Allocations: [],
    Holds: [], Templates: [], SendLog: [], RunLog: [], AuditLog: [], FeePolicies: [],
    Reconciliation: [], Landlords: [], Properties: [],
  };
  const inside = P.buildNotificationPreview_(minimal, '2026-11-22', {
    timeZone: TZ, nowIso: '2026-11-22T12:00:00-05:00', scriptProperties: smsLiveProps(),
  });
  assert.equal(inside.success, true, JSON.stringify(inside.errors));

  const outside = P.buildNotificationPreview_(minimal, '2026-11-22', {
    timeZone: TZ, nowIso: '2026-11-22T23:30:00-05:00', scriptProperties: smsLiveProps(),
  });
  assert.equal(outside.success, false,
    'a run outside the send window must be refused using the injected clock');
  assert.equal(outside.error_code, 'CONFIG_CONFLICT');
});

test('an SMS send-evidence gap does not fail the composed notification preview', () => {
  const stale = smsLiveProps({ SMS_ACCOUNT_BALANCE_CHECKED_AT: '2026-11-20T09:00:00-05:00' });
  assert.equal(build(stale).reasonCode, 'SMS_BALANCE_STALE',
    'the SMS dispatch path still refuses');

  const composed = P.buildNotificationSettingsForMode_([], stale, [], INSIDE_WINDOW);
  assert.equal(composed.ok, true,
    'an SMS-only evidence gap must not suppress the independent email channel');
});

test('email TEST with SMS DISABLED rejects contradictory Settings-tab SMS flags', () => {
  // LIVE shares the same composed-preview branch (emailMode !== DISABLED,
  // smsMode === DISABLED); TEST is used here because it is window-independent.
  const emailTestSmsDisabled = {
    APP_ENV: 'DEV', ADMIN_EMAIL: OWNER, APP_TIME_ZONE: TZ,
    EMAIL_SEND_MODE: 'TEST', EMAIL_ENABLED: 'true', LIVE_SEND_ENABLED: 'false',
    DRY_RUN_DEFAULT: 'true', FEE_AUTO_POST_ENABLED: 'false',
    SMS_ENABLED: 'false', SMS_LIVE_SEND_ENABLED: 'false', SMS_DRY_RUN_DEFAULT: 'true',
    EMAIL_FROM_NAME: 'Synthetic Rent Manager', EMAIL_REPLY_TO: OWNER,
    EMAIL_ALERT_RECIPIENT: OWNER, EMAIL_TEST_RECIPIENTS: 'tester@example.test',
  };

  // A valid DISABLED SMS configuration composes cleanly with email TEST.
  assert.equal(P.buildNotificationSettingsForMode_([], emailTestSmsDisabled, []).ok, true);

  for (const row of [
    { key: 'SMS_ENABLED', value: 'true' },
    { key: 'SMS_LIVE_SEND_ENABLED', value: 'true' },
    { key: 'SMS_DRY_RUN_DEFAULT', value: 'false' },
  ]) {
    const result = P.buildNotificationSettingsForMode_([row], emailTestSmsDisabled, []);
    assert.equal(result.ok, false, JSON.stringify(row));
    assert.ok(result.conflicts.some(conflict => conflict.key === row.key),
      `expected a ${row.key} conflict, got ${JSON.stringify(result.conflicts)}`);
  }
});

test('health is additive, derived from the mode and secret-free', () => {
  const disabled = P.buildSmsHealth_(smsDisabledProps());
  assert.equal(disabled.mode, 'DISABLED');
  assert.equal(disabled.enabled, false);
  assert.equal(disabled.killSwitch, true);
  assert.equal(disabled.brandClass, 'NOT_CONFIGURED');
  assert.equal(disabled.brandClassVerified, false);
  assert.equal(disabled.consentSync, 'NOT_CONFIGURED');
  assert.equal(disabled.caps.maxRecipientsPerRun, 50);

  const testHealth = P.buildSmsHealth_(smsTestProps());
  assert.equal(testHealth.mode, 'TEST');
  assert.equal(testHealth.enabled, true);
  assert.equal(testHealth.killSwitch, false);

  const liveHealth = P.buildSmsHealth_(smsLiveProps());
  assert.equal(liveHealth.mode, 'LIVE');
  assert.equal(liveHealth.brandClass, 'LOW_VOLUME_STANDARD');
  assert.equal(liveHealth.brandClassVerified, true);

  const json = JSON.stringify(liveHealth);
  assert.equal(json.includes('test-api-key-secret'), false);
  assert.equal(json.includes('+14785550101'), false, 'health never exposes a phone number');
});
