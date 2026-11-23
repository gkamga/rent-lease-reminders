import assert from 'node:assert/strict';
import test from 'node:test';
import { createEmailRuntime, OWNER } from './helpers/email-runtime.mjs';

/**
 * INC-07 E: state-machine extensions, owner recovery and stale classification.
 */

const EVENT_KEY = 'OVERDUE_RENT|T-001|2026-12|EMAIL';

function reservePayload(overrides = {}) {
  return {
    event_key: EVENT_KEY,
    run_id: 'RUN-20261206-OVERDUE_RENT-LIVE',
    notice_type: 'OVERDUE_RENT',
    tenant_id: 'T-001',
    lease_id: 'L-001',
    rent_period: '2026-12',
    channel: 'EMAIL',
    recipient_masked: 'te***@rent-fixture.test',
    amount_snapshot_cents: 45000,
    template_version: '1.0-fixture',
    actor: 'scheduled',
    ...overrides,
  };
}

test('state transitions allow recovery and owner resolution only', () => {
  const { context } = createEmailRuntime();
  const allowed = [
    ['', 'RESERVED'], ['RESERVED', 'SUBMITTING'], ['RESERVED', 'FAILED'],
    ['SUBMITTING', 'ACCEPTED'], ['SUBMITTING', 'FAILED'], ['SUBMITTING', 'UNKNOWN_REVIEW'],
    ['FAILED', 'RESERVED'], ['UNKNOWN_REVIEW', 'ACCEPTED'], ['UNKNOWN_REVIEW', 'FAILED'],
  ];
  for (const [from, to] of allowed) {
    assert.equal(context.evaluateSendStateTransition_(from, to).allowed, true, `${from}->${to}`);
  }
  const refused = [
    ['ACCEPTED', 'FAILED'], ['ACCEPTED', 'RESERVED'], ['FAILED', 'SUBMITTING'],
    ['UNKNOWN_REVIEW', 'RESERVED'], ['RESERVED', 'ACCEPTED'], ['', 'ACCEPTED'],
  ];
  for (const [from, to] of refused) {
    assert.equal(context.evaluateSendStateTransition_(from, to).allowed, false, `${from}->${to}`);
  }
});

test('internal primitives are trigger-safe; public wrappers keep the owner gate', () => {
  const { context, rowsOf } = createEmailRuntime({ active: '' });
  assert.throws(() => context.reserveNotificationEvent_(reservePayload()), /Access denied/);

  const reserved = context.reserveNotificationEventInternal_(reservePayload());
  assert.equal(reserved.success, true);
  assert.equal(rowsOf('SendLog').filter(row => row.event_key === EVENT_KEY).length, 1);
  assert.equal(rowsOf('SendLog').find(row => row.event_key === EVENT_KEY).status, 'RESERVED');

  const begun = context.beginNotificationSubmissionInternal_(EVENT_KEY);
  assert.equal(begun.success, true);
  const finalized = context.finalizeNotificationEventInternal_(EVENT_KEY, 'ACCEPTED', '', '');
  assert.equal(finalized.success, true);
  assert.equal(rowsOf('SendLog').find(row => row.event_key === EVENT_KEY).status, 'ACCEPTED');

  const again = context.finalizeNotificationEventInternal_(EVENT_KEY, 'UNKNOWN_REVIEW', '', '');
  assert.equal(again.success, false, 'a decided outcome is never overwritten');
});

test('owner recovery moves FAILED -> RESERVED and UNKNOWN -> ACCEPTED', () => {
  const { context, rowsOf } = createEmailRuntime({ active: OWNER });
  context.reserveNotificationEventInternal_(reservePayload());
  context.beginNotificationSubmissionInternal_(EVENT_KEY);
  context.finalizeNotificationEventInternal_(EVENT_KEY, 'FAILED', '', 'EMAIL_PROVIDER_REJECTED');

  const wrong = context.applySendLogOwnerTransition_(EVENT_KEY, 'UNKNOWN_REVIEW', 'ACCEPTED',
    'EMAIL_UNKNOWN_RESOLVED', 'wrong source');
  assert.equal(wrong.success, false);

  const retry = context.applySendLogOwnerTransition_(EVENT_KEY, 'FAILED', 'RESERVED',
    'EMAIL_EVENT_RETRY_AUTHORIZED', 'owner retry', '');
  assert.equal(retry.success, true);
  assert.equal(rowsOf('SendLog').find(row => row.event_key === EVENT_KEY).status, 'RESERVED');

  context.beginNotificationSubmissionInternal_(EVENT_KEY);
  context.finalizeNotificationEventInternal_(EVENT_KEY, 'UNKNOWN_REVIEW', '', 'EMAIL_PROVIDER_OUTCOME_UNKNOWN');
  const resolved = context.applySendLogOwnerTransition_(EVENT_KEY, 'UNKNOWN_REVIEW', 'ACCEPTED',
    'EMAIL_UNKNOWN_RESOLVED', 'checked Gmail Sent');
  assert.equal(resolved.success, true);
  assert.equal(rowsOf('SendLog').find(row => row.event_key === EVENT_KEY).status, 'ACCEPTED');

  const auditActions = rowsOf('AuditLog').map(row => row.action);
  assert.ok(auditActions.includes('EMAIL_EVENT_RETRY_AUTHORIZED'));
  assert.ok(auditActions.includes('EMAIL_UNKNOWN_RESOLVED'));
});

test('stale RESERVED becomes FAILED and stale SUBMITTING becomes UNKNOWN_REVIEW', () => {
  const { context } = createEmailRuntime();
  const now = Date.parse('2026-12-06T12:00:00Z');
  const old = '2026-12-06T11:30:00Z';
  const fresh = '2026-12-06T11:55:00Z';

  const reserved = context.classifyStaleEmailAttempt_(
    { status: 'RESERVED', attempted_at: old, updated_at: old }, now, 15 * 60 * 1000);
  assert.deepEqual(JSON.parse(JSON.stringify(reserved)), {
    stale: true, status: 'RESERVED', targetStatus: 'FAILED',
    reasonCode: 'ABANDONED_BEFORE_SUBMISSION',
  });

  const submitting = context.classifyStaleEmailAttempt_(
    { status: 'SUBMITTING', attempted_at: old, updated_at: old }, now, 15 * 60 * 1000);
  assert.equal(submitting.targetStatus, 'UNKNOWN_REVIEW');
  assert.equal(submitting.reasonCode, 'SUBMISSION_OUTCOME_UNKNOWN');

  assert.equal(context.classifyStaleEmailAttempt_(
    { status: 'RESERVED', updated_at: fresh }, now, 15 * 60 * 1000).stale, false);
  for (const status of ['ACCEPTED', 'FAILED', 'UNKNOWN_REVIEW', 'SUPPRESSED', 'HELD']) {
    assert.equal(context.classifyStaleEmailAttempt_(
      { status, updated_at: old }, now, 15 * 60 * 1000).stale, false, status);
  }
  assert.equal(context.classifyStaleEmailAttempt_(
    { status: 'SUBMITTING', updated_at: 'not-a-time' }, now, 15 * 60 * 1000).stale, true,
  'an unreadable timestamp cannot be trusted');
});

test('evidence rows never expose an unmasked recipient', () => {
  const { context } = createEmailRuntime();
  const redacted = context.redactSendLogRowForEvidence_({
    event_key: EVENT_KEY, recipient_masked: 'te***@rent-fixture.test',
    recipient: 'tenant001@rent-fixture.test', status: 'ACCEPTED',
  });
  assert.equal('recipient' in redacted, false);
  assert.equal(JSON.stringify(redacted).includes('tenant001'), false);
});
