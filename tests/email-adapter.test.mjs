import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import test from 'node:test';
import { root, sourceFiles } from './helpers/apps-script.mjs';
import { createEmailRuntime } from './helpers/email-runtime.mjs';

/**
 * INC-07 C: MailApp adapter contract, error classification and no-retry rule.
 */

const payload = {
  to: 'tenant@example.com',
  subject: 'Rent reminder',
  body: 'Plain text body.',
  name: 'Synthetic Rent Manager',
  replyTo: 'owner@foundation.test',
};

function runtime() { return createEmailRuntime(); }

function captureError(fn) {
  try { fn(); } catch (error) { return error; }
  assert.fail('expected an error');
}

test('the adapter calls MailApp exactly once with only the approved options', () => {
  const { context, shared } = runtime();
  const result = context.submitEmail_({ ...payload });
  assert.equal(result.ok, true);
  assert.equal(result.accepted, true);
  assert.equal(result.providerId, '');
  assert.equal(shared.sends.length, 1);
  assert.deepEqual(Object.keys(shared.sends[0]).sort(), [
    'body', 'name', 'replyTo', 'subject', 'to',
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(shared.sends[0])), payload);
});

test('the adapter never holds the script lock during a provider call', () => {
  const { context, shared } = runtime();
  context.submitEmail_({ ...payload });
  assert.equal(shared.lockHeldDuringSend, false);
});

test('payload validation rejects every forbidden field before any provider call', () => {
  const { context, shared } = runtime();
  for (const key of ['cc', 'bcc', 'attachments', 'htmlBody', 'from']) {
    const error = captureError(() => context.submitEmail_({ ...payload, [key]: 'x' }));
    assert.equal(error.emailErrorCode, 'EMAIL_PAYLOAD_INVALID', key);
    assert.equal(error.emailClassification, 'FAILED', key);
  }
  assert.equal(shared.sends.length, 0);
});

test('payload validation rejects header injection and malformed addresses', () => {
  const { context, shared } = runtime();
  for (const bad of [
    { to: 'Name <tenant@example.com>' },
    { to: 'tenant@example.com, other@example.com' },
    { replyTo: 'owner@foundation.test\r\nBcc: x@example.com' },
    { subject: 'Line one\nLine two' },
    { subject: '   ' },
    { body: '' },
    { name: 'Bad\r\nName' },
    { subject: 'x'.repeat(261) },
  ]) {
    const error = captureError(() => context.submitEmail_({ ...payload, ...bad }));
    assert.equal(error.emailErrorCode, 'EMAIL_PAYLOAD_INVALID', JSON.stringify(bad));
  }
  assert.equal(shared.sends.length, 0);
});

test('recognized pre-acceptance rejections are FAILED, unknown throws are UNKNOWN_REVIEW', () => {
  const cases = [
    ['Invalid recipient address', 'FAILED', 'EMAIL_PROVIDER_INVALID_RECIPIENT'],
    ['Daily quota exceeded', 'FAILED', 'EMAIL_PROVIDER_QUOTA_EXCEEDED'],
    ['Authorization required for this scope', 'FAILED', 'EMAIL_PROVIDER_AUTH_FAILED'],
    ['Unexpected backend termination', 'UNKNOWN_REVIEW', 'EMAIL_PROVIDER_OUTCOME_UNKNOWN'],
  ];
  for (const [message, classification, code] of cases) {
    const { context, shared } = runtime();
    shared.mailBehavior = () => { throw new Error(message); };
    const error = captureError(() => context.submitEmail_({ ...payload }));
    assert.equal(error.emailClassification, classification, message);
    assert.equal(error.emailErrorCode, code, message);
    assert.equal(shared.sends.length, 1, 'the adapter never retries');
  }
});

test('a missing provider fails closed and never sends', () => {
  const context = vm.createContext({ console });
  for (const file of sourceFiles) {
    vm.runInContext(readFileSync(join(root, file), 'utf8'), context, { filename: file });
  }
  const error = captureError(() => context.submitEmail_({ ...payload }));
  assert.equal(error.emailErrorCode, 'EMAIL_PROVIDER_UNAVAILABLE');
  assert.equal(error.emailClassification, 'FAILED');
});

test('quota reads fail closed when the host cannot answer', () => {
  const { context, shared } = runtime();
  assert.deepEqual({ ...context.readRemainingDailyQuota_() }, { ok: true, remaining: 100, reasonCode: '' });
  shared.quotaRemaining = 7;
  assert.equal(context.readRemainingDailyQuota_().remaining, 7);
  shared.quotaError = true;
  const failed = context.readRemainingDailyQuota_();
  assert.equal(failed.ok, false);
  assert.equal(failed.reasonCode, 'EMAIL_QUOTA_UNAVAILABLE');
});

test('the TEST envelope is the only copy deviation', () => {
  const { context } = runtime();
  const envelope = context.buildTestEmailEnvelope_('Subject', 'Body');
  assert.equal(envelope.subject, '[TEST] Subject');
  assert.equal(envelope.body.startsWith('TEST MESSAGE — NO ACTION REQUIRED\n\n'), true);
  assert.ok(envelope.body.endsWith('Body'));
});
