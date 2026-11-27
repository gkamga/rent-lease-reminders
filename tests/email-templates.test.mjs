import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import test from 'node:test';
import { root, sourceFiles } from './helpers/apps-script.mjs';
import { loadCsvRows } from './helpers/email-runtime.mjs';

/**
 * INC-07 I: email template approval, subject/body limits, LIVE test-copy
 * rejection, TEST envelope and digest stability.
 */

const context = vm.createContext({ console });
for (const file of sourceFiles) {
  vm.runInContext(readFileSync(join(root, file), 'utf8'), context, { filename: file });
}
const P = context;
const TEMPLATES = loadCsvRows('Templates');

function liveTemplate() {
  const row = TEMPLATES.find(template =>
    template.notice_type === 'OVERDUE_RENT' && template.channel === 'EMAIL');
  return {
    ...row,
    subject: 'Outstanding balance: {{rent_period}}',
    body: 'Hello {{tenant_name}}, your {{rent_period}} balance is {{period_balance}}.',
    version: '2.0',
    approved_by: 'synthetic-owner',
  };
}

test('LIVE rejects fixture and test copy; TEST accepts it', () => {
  const fixtureTemplate = TEMPLATES.find(template =>
    template.notice_type === 'OVERDUE_RENT' && template.channel === 'EMAIL');
  assert.equal(P.validateEmailTemplateForMode_(fixtureTemplate, 'LIVE').reasonCode,
    'TEMPLATE_TEST_COPY');
  assert.equal(P.validateEmailTemplateForMode_(fixtureTemplate, 'TEST').ok, true);
  assert.equal(P.validateEmailTemplateForMode_(liveTemplate(), 'LIVE').ok, true);
});

test('subject and body rules fail closed', () => {
  const base = liveTemplate();
  for (const [overrides, reason] of [
    [{ subject: '' }, 'TEMPLATE_INVALID'],
    [{ subject: 'Line one\nLine two' }, 'TEMPLATE_INVALID'],
    [{ subject: 'x'.repeat(201) }, 'TEMPLATE_INVALID'],
    [{ body: '' }, 'TEMPLATE_INVALID'],
    [{ body: 'x'.repeat(4001) }, 'TEMPLATE_INVALID'],
    [{ body: 'Hello {{unknown_placeholder}}' }, 'TEMPLATE_INVALID'],
    [{ body: 'Hello {{tenant_name' }, 'TEMPLATE_INVALID'],
    [{ body: 'Hello {{tenant_name}} }' }, 'TEMPLATE_INVALID'],
    [{ approved_by: '' }, 'TEMPLATE_NOT_APPROVED'],
  ]) {
    assert.equal(P.validateEmailTemplateForMode_({ ...base, ...overrides }, 'LIVE').reasonCode,
      reason, JSON.stringify(overrides));
  }
});

test('exactly one active approved email template is selected per notice type', () => {
  const fixture = TEMPLATES.filter(template =>
    template.notice_type === 'OVERDUE_RENT' && template.channel === 'EMAIL');
  assert.equal(P.selectEmailTemplateForMode_(fixture, 'OVERDUE_RENT', 'TEST').ok, true);
  assert.equal(P.selectEmailTemplateForMode_([], 'OVERDUE_RENT', 'TEST').reasonCode,
    'TEMPLATE_MISSING');
  assert.equal(P.selectEmailTemplateForMode_(
    [fixture[0], { ...fixture[0], template_id: 'TMPL-99' }], 'OVERDUE_RENT', 'TEST').reasonCode,
  'TEMPLATE_CONFLICT');
  assert.equal(P.selectEmailTemplateForMode_(
    [{ ...fixture[0], approved_by: '' }], 'OVERDUE_RENT', 'TEST').reasonCode,
  'TEMPLATE_NOT_APPROVED');
  assert.equal(P.selectEmailTemplateForMode_(
    [{ ...fixture[0], active: 'False' }], 'OVERDUE_RENT', 'TEST').reasonCode,
  'TEMPLATE_MISSING');
});

test('the TEST envelope is added without mutating the stored template', () => {
  const fixtureTemplate = TEMPLATES.find(template =>
    template.notice_type === 'OVERDUE_RENT' && template.channel === 'EMAIL');
  const before = JSON.stringify(fixtureTemplate);
  const rendered = P.renderNotificationTemplate_(fixtureTemplate, P.buildTestTemplateValues_('OVERDUE_RENT'));
  assert.equal(rendered.ok, true);
  const envelope = P.buildTestEmailEnvelope_(rendered.subject, rendered.body);
  assert.equal(envelope.subject, '[TEST] ' + rendered.subject);
  assert.ok(envelope.body.startsWith('TEST MESSAGE — NO ACTION REQUIRED'));
  assert.equal(JSON.stringify(fixtureTemplate), before);
});

test('the payload digest is stable and changes with any payload field', () => {
  const payload = { to: 'tenant@example.com', subject: 'Subject', body: 'Body' };
  const first = P.computeEmailPayloadDigest_(
    P.canonicalEmailPayloadText_(payload, 'TMPL-01', '2.0'));
  const same = P.computeEmailPayloadDigest_(
    P.canonicalEmailPayloadText_({ ...payload, to: 'tenant@Example.COM' }, 'TMPL-01', '2.0'));
  assert.equal(first, same, 'the domain is normalized before digesting');
  const changedTo = P.computeEmailPayloadDigest_(
    P.canonicalEmailPayloadText_({ ...payload, to: 'other@example.com' }, 'TMPL-01', '2.0'));
  const changedBody = P.computeEmailPayloadDigest_(
    P.canonicalEmailPayloadText_({ ...payload, body: 'Body changed' }, 'TMPL-01', '2.0'));
  const changedVersion = P.computeEmailPayloadDigest_(
    P.canonicalEmailPayloadText_(payload, 'TMPL-01', '2.1'));
  for (const value of [changedTo, changedBody, changedVersion]) {
    assert.notEqual(value, first);
  }
});

test('overdue templates describe landlord records, not reconciliation, and keep the breakdown', () => {
  const overdue = TEMPLATES.filter(template => template.notice_type === 'OVERDUE_RENT');
  assert.ok(overdue.length > 0);
  for (const template of overdue) {
    const text = String(template.subject || '') + ' ' + String(template.body || '');
    assert.equal(/reconciled/i.test(text), false,
      'overdue copy must not describe reconciliation');
    assert.ok(/\{\{unpaid_rent\}\}|\{\{period_balance\}\}/.test(text),
      'the overdue copy keeps the unpaid-rent amount');
    assert.ok(/\{\{unpaid_fee\}\}/.test(text), 'the overdue copy keeps the fee amount');
  }
  const email = overdue.find(template => template.channel === 'EMAIL');
  assert.ok(/\{\{as_of_date\}\}/.test(String(email.body)),
    'the email copy keeps the as-of date');
});
