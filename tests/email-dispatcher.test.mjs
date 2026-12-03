import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createEmailRuntime, fixtureData, loadCsvRows, liveProperties,
  emailSettingsRows, TZ, OWNER,
} from './helpers/email-runtime.mjs';

/**
 * INC-07 F: LIVE dispatcher — run marker, preflight order, per-event loop,
 * locked reservation/finalization, kill switch, budgets and alerts.
 */

const RUN_DATE = '2026-12-06';
const BASE_MS = Date.parse('2026-12-06T09:00:00-05:00');
const RUNTIME_DOMAIN = 'rent-manager' + '.com';

function cleanTemplates() {
  return loadCsvRows('Templates').map(row => ({
    ...row,
    subject: row.subject.replace(/test template/i, 'rent notice'),
    body: row.body.replace(/TEST TEMPLATE;?|This is a TEST TEMPLATE\./gi, ''),
    version: '2.0',
    approved_by: 'synthetic-owner',
  }));
}

function liveData() {
  const data = JSON.parse(JSON.stringify(fixtureData()));
  for (const tenant of data.Tenants) {
    tenant.email = `tenant${String(tenant.tenant_id).slice(2)}@` + RUNTIME_DOMAIN;
  }
  data.Templates = cleanTemplates();
  data.Settings = emailSettingsRows('LIVE');
  return data;
}

function runtime(options = {}) {
  const properties = liveProperties({ EMAIL_MAX_RECIPIENTS_PER_RUN: '3', ...(options.properties || {}) });
  return createEmailRuntime({
    properties,
    tabs: (options.tabs && options.tabs()) || liveData(),
    quota: options.quota === undefined ? 100 : options.quota,
    now: options.now || BASE_MS,
  });
}

function dispatch(env, options = {}) {
  let clockMs = options.startMs === undefined ? BASE_MS : options.startMs;
  const clock = options.clock || (() => clockMs);
  return env.context.runEmailDispatchForDate_(RUN_DATE, 'OWNER', {
    now: new Date(options.nowMs === undefined ? BASE_MS : options.nowMs),
    clock,
    quota: options.quotaResult,
    adapter: options.adapter,
  });
}

function sendCount(env) { return env.shared.sends.length; }
function tenantSends(env) {
  return env.shared.sends.filter(sent => !String(sent.subject).startsWith('[Rent Manager]'));
}

test('a capped LIVE dispatch reserves, submits and finalizes every event', () => {
  const env = runtime();
  const sendLogBefore = env.rowsOf('SendLog').length;
  const result = dispatch(env);

  assert.equal(result.status, 'COMPLETE', JSON.stringify(result));
  assert.equal(result.counts.accepted, 3);
  assert.equal(result.counts.failed, 0);
  assert.equal(result.counts.unknown, 0);
  assert.equal(sendCount(env), 3);
  assert.equal(env.shared.lockHeldDuringSend, false, 'no lock is held during a provider call');

  const sendRows = env.rowsOf('SendLog').slice(sendLogBefore);
  assert.equal(sendRows.length, 3);
  for (const row of sendRows) {
    assert.equal(row.status, 'ACCEPTED');
    assert.equal(row.channel, 'EMAIL');
    assert.equal(row.provider_id, '');
    assert.ok(row.recipient_masked.includes('***'));
  }

  const run = env.rowsOf('RunLog').find(row => row.run_id === 'RUN-20261206-OVERDUE_RENT-LIVE');
  assert.ok(run);
  assert.equal(run.status, 'COMPLETE');
  assert.equal(String(run.sent_count), '3');
  assert.equal(String(run.eligible_count), '3');

  const actions = env.rowsOf('AuditLog').map(row => row.action);
  assert.ok(actions.includes('EMAIL_DISPATCH_COMPLETED'));
  assert.equal(actions.filter(action => action === 'NOTIFICATION_EVENT_RESERVED').length, 3);
  assert.equal(actions.filter(action => action === 'NOTIFICATION_EVENT_FINALIZED').length, 3);

  for (const sent of env.shared.sends) {
    assert.equal(Object.keys(sent).includes('cc'), false);
    assert.equal(Object.keys(sent).includes('bcc'), false);
    assert.equal(String(sent.to).includes(RUNTIME_DOMAIN), true);
  }
});

test('a duplicate trigger on the same date sends nothing', () => {
  const env = runtime();
  dispatch(env);
  const sends = sendCount(env);
  const second = dispatch(env);
  assert.equal(second.status, 'ALREADY_COMPLETE');
  assert.equal(second.reasonCode, 'ALREADY_COMPLETE');
  assert.equal(sendCount(env), sends);
});
test('insufficient whole-batch quota sends nothing and records BLOCKED_QUOTA', () => {
  const env = runtime({ quota: 2 });
  const sendLogBefore = env.rowsOf('SendLog').length;
  const result = dispatch(env);
  assert.equal(result.status, 'BLOCKED_QUOTA');
  assert.equal(result.reasonCode, 'EMAIL_QUOTA_INSUFFICIENT');
  assert.equal(tenantSends(env).length, 0);
  assert.equal(sendCount(env), 1, 'only the aggregated owner alert is sent');
  assert.equal(env.rowsOf('SendLog').length, sendLogBefore);
  const run = env.rowsOf('RunLog').find(row => row.run_id === 'RUN-20261206-OVERDUE_RENT-LIVE');
  assert.equal(run.status, 'BLOCKED_QUOTA');
  assert.ok(env.rowsOf('AuditLog').some(row => row.action === 'EMAIL_QUOTA_BLOCKED'));
});

test('the kill switch stops the run before the next submission', () => {
  const env = runtime();
  const sendLogBefore = env.rowsOf('SendLog').length;
  env.shared.mailBehavior = () => { env.properties.EMAIL_KILL_SWITCH = 'true'; };
  const result = dispatch(env);
  assert.equal(result.stopped_reason, 'BLOCKED_KILL_SWITCH');
  assert.equal(result.status, 'PARTIAL');
  assert.equal(result.counts.accepted, 1);
  assert.equal(tenantSends(env).length, 1);
  assert.equal(sendCount(env), 1, 'the kill switch also suppresses the owner alert');
  const accepted = env.rowsOf('SendLog').slice(sendLogBefore)
    .filter(row => row.status === 'ACCEPTED');
  assert.equal(accepted.length, 1);
});

test('the time budget stops before reserving more work', () => {
  const env = runtime();
  let t = BASE_MS;
  env.shared.mailBehavior = () => { t = BASE_MS + 300000; };
  const result = dispatch(env, { clock: () => t });
  assert.equal(result.stopped_reason, 'TIME_BUDGET_EXHAUSTED');
  assert.equal(result.status, 'PARTIAL');
  assert.equal(result.counts.accepted, 1);
  assert.equal(tenantSends(env).length, 1);
});

test('a quota drop mid-run stops before the next reservation', () => {
  const env = runtime({ properties: { EMAIL_MAX_RECIPIENTS_PER_RUN: '20' } });
  let sent = 0;
  env.shared.mailBehavior = () => {
    sent++;
    if (sent === 10) { env.shared.quotaRemaining = 2; }
  };
  const result = dispatch(env, { clock: () => BASE_MS });
  assert.equal(result.stopped_reason, 'QUOTA_EXHAUSTED');
  assert.equal(result.status, 'PARTIAL');
  assert.equal(result.counts.accepted, 10);
  assert.equal(tenantSends(env).length, 10);
});

test('unknown provider outcomes become UNKNOWN_REVIEW and one redacted alert is sent', () => {
  const env = runtime();
  env.shared.mailBehavior = (options) => {
    if (String(options.subject).startsWith('[Rent Manager]')) { return undefined; }
    throw new Error('Unexpected backend termination');
  };
  const result = dispatch(env);
  assert.equal(result.status, 'PARTIAL');
  assert.equal(result.counts.unknown, 3);
  assert.equal(result.counts.failed, 0);
  const rows = env.rowsOf('SendLog').filter(row =>
    row.status === 'UNKNOWN_REVIEW' && row.notice_type === 'OVERDUE_RENT' &&
    String(row.rent_period) === '2026-12');
  assert.equal(rows.length, 3);
  assert.equal(rows.every(row => row.error_code === 'EMAIL_PROVIDER_OUTCOME_UNKNOWN'), true);

  const alert = env.shared.sends.find(sent => String(sent.subject).startsWith('[Rent Manager]'));
  assert.ok(alert, 'the aggregated alert is sent through the same provider');
  assert.equal(alert.to, OWNER);
  assert.equal(String(alert.body).includes('@'), false, 'alert body carries no address');
  assert.equal(String(alert.body).includes('Unknown review: 3'), true);
  assert.ok(env.rowsOf('AuditLog').some(row => row.action === 'EMAIL_OWNER_ALERT_SENT'));
});

test('a failed alert leaves audit evidence and never masks the run result', () => {
  const env = runtime();
  env.shared.mailBehavior = (options) => {
    if (String(options.subject).startsWith('[Rent Manager]')) { throw new Error('alert unavailable'); }
    throw new Error('Unexpected backend termination');
  };
  const result = dispatch(env);
  assert.equal(result.status, 'PARTIAL');
  assert.ok(env.rowsOf('AuditLog').some(row => row.action === 'EMAIL_OWNER_ALERT_FAILED'));
});

// ---------------------------------------------------------------------------
// Pre-send guard (direct)
// ---------------------------------------------------------------------------

function livePlan(env) {
  const data = liveData();
  const config = env.context.buildEmailDeliverySettings_(
    emailSettingsRows('LIVE'),
    liveProperties({ EMAIL_MAX_RECIPIENTS_PER_RUN: '3' }),
    new Date(BASE_MS), { tenantRows: data.Tenants }
  );
  assert.equal(config.ok, true, JSON.stringify(config));
  const preview = env.context.buildNotificationPreview_(data, RUN_DATE, {
    timeZone: TZ, nowIso: new Date(BASE_MS).toISOString(),
    scriptProperties: liveProperties({ EMAIL_MAX_RECIPIENTS_PER_RUN: '3' }),
    types: ['OVERDUE_RENT', 'UPCOMING_RENT', 'LEASE_RENEWAL'],
  });
  const plan = env.context.buildEmailWorkPlan_(preview, {
    config, tenantRows: data.Tenants, sendLogRows: data.SendLog,
    templates: data.Templates, reconciliationRows: data.Reconciliation,
    snapshottedAtMs: BASE_MS,
  });
  assert.equal(plan.ok, true, JSON.stringify(plan.errors));
  return { data, config, preview, plan, item: plan.items[0] };
}

test('the pre-send guard blocks a changed contact, amount, stale snapshot or hold', () => {
  const env = runtime();
  const { data, config, preview, item } = livePlan(env);
  const guard = (guardData, guardPreview = preview) => env.context.validateEmailEventBeforeSend_(
    item, config, guardData, guardPreview, BASE_MS, BASE_MS
  );
  const buildPreview = (d) => env.context.buildNotificationPreview_(d, RUN_DATE, {
    timeZone: TZ, nowIso: new Date(BASE_MS).toISOString(),
    scriptProperties: liveProperties({ EMAIL_MAX_RECIPIENTS_PER_RUN: '3' }),
    types: ['OVERDUE_RENT', 'UPCOMING_RENT', 'LEASE_RENEWAL'],
  });

  assert.equal(guard(data).ok, true, JSON.stringify(guard(data)));

  const changedContact = JSON.parse(JSON.stringify(data));
  changedContact.Tenants.find(t => t.tenant_id === item.tenant_id).email =
    `changed${String(item.tenant_id).slice(2)}@` + RUNTIME_DOMAIN;
  assert.equal(guard(changedContact).reasonCode, 'EMAIL_RECIPIENT_CHANGED');

  const changedAmount = JSON.parse(JSON.stringify(preview));
  changedAmount.workflows.OVERDUE_RENT.decisions.find(d => d.event_key === item.event_key)
    .amount_snapshot_cents = item.amount_cents + 100;
  assert.equal(guard(data, changedAmount).reasonCode, 'EMAIL_AMOUNT_CHANGED');

  // Reconciliation no longer gates an overdue send; an OPEN period stays valid.
  const notReady = JSON.parse(JSON.stringify(data));
  notReady.Reconciliation.find(r => r.rent_period === item.rent_period).status = 'OPEN';
  assert.equal(guard(notReady).ok, true, JSON.stringify(guard(notReady)));

  // The fresh guard preview must instead reject a stale or missing snapshot.
  const staleSnapshot = JSON.parse(JSON.stringify(data));
  staleSnapshot.OutstandingRent = staleSnapshot.OutstandingRent.map(r =>
    r.tenant_id === item.tenant_id && r.rent_period === item.rent_period
      ? { ...r, as_of_date: '2026-11-20' } : r);
  assert.equal(guard(staleSnapshot, buildPreview(staleSnapshot)).reasonCode,
    'OUTSTANDING_BALANCE_STALE');

  const missingSnapshot = JSON.parse(JSON.stringify(data));
  missingSnapshot.OutstandingRent = missingSnapshot.OutstandingRent.filter(r =>
    !(r.tenant_id === item.tenant_id && r.rent_period === item.rent_period));
  assert.equal(guard(missingSnapshot, buildPreview(missingSnapshot)).reasonCode,
    'NO_OUTSTANDING_BALANCE');

  const held = JSON.parse(JSON.stringify(data));
  held.Holds = [{ hold_id: 'HLD-999', tenant_id: item.tenant_id,
    rent_period_or_lease_id: item.rent_period, reason: 'Synthetic dispute',
    active: 'True', created_at: '', cleared_at: '' }];
  assert.equal(guard(held).reasonCode, 'TENANT_HOLD');

  const noLongerEligible = JSON.parse(JSON.stringify(preview));
  const changedDecision = noLongerEligible.workflows.OVERDUE_RENT.decisions
    .find(d => d.event_key === item.event_key);
  changedDecision.decision = 'HOLD';
  changedDecision.reason_code = 'OUTSTANDING_BALANCE_STALE';
  assert.equal(guard(data, noLongerEligible).reasonCode, 'OUTSTANDING_BALANCE_STALE');

  const staleGuard = env.context.validateEmailEventBeforeSend_(
    item, config, data, preview, BASE_MS + 121000, BASE_MS);
  assert.equal(staleGuard.ok, false);
  assert.equal(staleGuard.reasonCode, 'SNAPSHOT_STALE');
});

test('INC-13: a pause or unresolved operation recorded after preview blocks the pre-send guard', () => {
  const env = runtime();
  const { data, config, preview, item } = livePlan(env);
  const guard = (guardData) => env.context.validateEmailEventBeforeSend_(
    item, config, guardData, preview, BASE_MS, BASE_MS
  );

  const paused = JSON.parse(JSON.stringify(data));
  paused.Tenants.find(t => t.tenant_id === item.tenant_id).reminders_paused = 'True';
  assert.equal(guard(paused).reasonCode, 'TENANT_REMINDERS_PAUSED');

  const blocked = JSON.parse(JSON.stringify(data));
  blocked.AuditLog = (blocked.AuditLog || []).concat([{
    audit_id: 'AUD-OP-1', at: '2026-12-06T08:00:00-05:00',
    actor: OWNER, action: 'OPERATION_STARTED', entity_type: 'OPERATION',
    entity_id: 'OP-00001', reason: '', before_redacted: '',
    after_redacted: JSON.stringify({
      action: 'TENANT_SAVE',
      writes: [{ tab: 'Tenants', key: 'tenant_id', id: item.tenant_id }],
    }),
  }]);
  assert.equal(guard(blocked).reasonCode, 'UNRESOLVED_FINANCIAL_OPERATION');
});

test('an existing SendLog key is blocked again immediately before reservation', () => {
  const env = runtime();
  const { data, config, preview, item } = livePlan(env);
  const withPrior = JSON.parse(JSON.stringify(data));
  withPrior.SendLog.push({
    event_key: item.event_key, run_id: 'RUN-OLD', notice_type: item.notice_type,
    tenant_id: item.tenant_id, lease_id: item.lease_id, rent_period: item.rent_period,
    channel: 'EMAIL', recipient_masked: item.recipient_masked,
    amount_snapshot_cents: item.amount_cents, template_version: item.template_version,
    status: 'ACCEPTED', provider_id: '', error_code: '', attempted_at: '', updated_at: '',
  });
  const result = env.context.validateEmailEventBeforeSend_(
    item, config, withPrior, preview, BASE_MS, BASE_MS);
  assert.equal(result.ok, false);
  assert.equal(result.reasonCode, 'ALREADY_SUBMITTED');
});

test('a kill switch set between reservation and submission aborts without sending', () => {
  const env = runtime();
  const original = env.context.readEmailSafetyFlags_;
  let calls = 0;
  env.context.readEmailSafetyFlags_ = function () {
    calls += 1;
    const flags = original();
    if (calls >= 3) { return { ...flags, killSwitch: true }; }
    return flags;
  };
  const result = dispatch(env);
  assert.equal(result.stopped_reason, 'BLOCKED_KILL_SWITCH');
  assert.equal(result.counts.accepted, 0);
  assert.equal(result.counts.failed, 1);
  assert.equal(tenantSends(env).length, 0);
  assert.equal(sendCount(env), 0, 'the alert is suppressed while the switch is active');
  const failed = env.rowsOf('SendLog').find(row =>
    row.status === 'FAILED' && row.error_code === 'BLOCKED_KILL_SWITCH');
  assert.ok(failed, 'the reserved row is closed out as a pre-acceptance failure');
});

test('a kill switch active at run start records BLOCKED_KILL_SWITCH and sends nothing', () => {
  const env = runtime({ properties: { EMAIL_KILL_SWITCH: 'true' } });
  const sendLogBefore = env.rowsOf('SendLog').length;
  const result = dispatch(env);
  assert.equal(result.status, 'BLOCKED_KILL_SWITCH');
  assert.equal(result.reasonCode, 'BLOCKED_KILL_SWITCH');
  assert.equal(result.counts.accepted, 0);
  assert.equal(sendCount(env), 0);
  assert.equal(env.rowsOf('SendLog').length, sendLogBefore);
  const run = env.rowsOf('RunLog').find(row => row.run_id === 'RUN-20261206-NONE-LIVE');
  assert.ok(run);
  assert.equal(run.status, 'BLOCKED_KILL_SWITCH');
  assert.ok(env.rowsOf('AuditLog').some(row => row.action === 'EMAIL_CONFIG_REFUSED'));
});

test('scheduled LIVE email dispatch covers upcoming, overdue and renewal dates', () => {
  const cases = [
    ['2026-10-20', 'LEASE_RENEWAL'],
    ['2026-11-25', 'UPCOMING_RENT'],
    ['2026-12-06', 'OVERDUE_RENT'],
  ];
  for (const [date, noticeType] of cases) {
    const env = runtime();
    const runNow = new Date(`${date}T09:00:00-05:00`);
    const result = env.context.runEmailDispatchForDate_(date, 'SCHEDULED', {
      now: runNow,
      clock: () => runNow.getTime(),
    });

    assert.equal(result.status, 'COMPLETE', `${date}: ${JSON.stringify(result)}`);
    assert.ok(result.counts.accepted >= 1, `${date}: no email accepted`);
    const rows = env.rowsOf('SendLog')
      .filter(row => String(row.channel).toUpperCase() === 'EMAIL');
    assert.ok(rows.some(row => row.notice_type === noticeType),
      `${date}: expected ${noticeType}`);
  }
});
