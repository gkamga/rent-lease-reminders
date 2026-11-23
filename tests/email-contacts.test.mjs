import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import test from 'node:test';
import { root, sourceFiles } from './helpers/apps-script.mjs';

/**
 * INC-07 B: strict direct-recipient validation, reserved domains and masking.
 */

const context = vm.createContext({ console });
for (const file of sourceFiles) {
  vm.runInContext(readFileSync(join(root, file), 'utf8'), context, { filename: file });
}
const P = context;

test('strict validation accepts only a bare address', () => {
  for (const value of [
    'tenant@example.com', 'a.b+c-d_e@sub.example.test',
    'user@xn--bcher-kva.example', '  owner@example.net  ',
  ]) {
    assert.equal(P.isStrictEmailAddress_(value), true, value);
  }
});

test('display names, lists and header text are rejected', () => {
  for (const value of [
    'Name <tenant@example.com>', 'tenant@example.com, other@example.com',
    'tenant@example.com; other@example.com', 'tenant@example.com\r\nBcc: x@example.com',
    '"tenant"@example.com', 'tenant@example.com\\', 'tenant name@example.com',
  ]) {
    assert.equal(P.isStrictEmailAddress_(value), false, value);
  }
});

test('structural address rules fail closed', () => {
  for (const value of [
    '', 'plainaddress', '@example.com', 'tenant@', 'tenant@@example.com',
    '.tenant@example.com', 'tenant.@example.com', 'ten..ant@example.com',
    'tenant@.example.com', 'tenant@example..com', 'tenant@example.com.',
    'tenant@-example.test', 'tenant@example-.test', 'tenant@' + 'example.t',
    'tenant@example', 'tenant@exa_mple.com', 'ténant@example.com',
    'tenant@example.com\n',
  ]) {
    assert.equal(P.isStrictEmailAddress_(value), false, JSON.stringify(value));
  }
});

test('length limits are enforced on the local part and the whole address', () => {
  assert.equal(P.isStrictEmailAddress_(`${'a'.repeat(64)}@example.com`), true);
  assert.equal(P.isStrictEmailAddress_(`${'a'.repeat(65)}@example.com`), false);
  assert.equal(P.isStrictEmailAddress_(`${'a'.repeat(64)}@${'b'.repeat(180)}.com`), false);
  assert.equal(P.parseStrictEmailAddress_(`${'a'.repeat(65)}@example.com`).reasonCode,
    'EMAIL_ADDRESS_INVALID');
});

test('the domain is normalized but the local part is preserved', () => {
  const parsed = P.parseStrictEmailAddress_('Tenant.Local@Example.COM');
  assert.equal(parsed.ok, true);
  assert.equal(parsed.address, 'Tenant.Local@Example.COM');
  assert.equal(parsed.normalized, 'Tenant.Local@example.com');
  assert.equal(P.normalizeEmailForComparison_('Tenant.Local@Example.COM'),
    'Tenant.Local@example.com');
  assert.equal(P.normalizeEmailForComparison_('bad address'), '');
});

test('reserved test domains are identified for LIVE rejection', () => {
  for (const value of [
    'a@example.com', 'a@example.org', 'a@example.net',
    'a@tenant.test', 'a@tenant.invalid', 'a@tenant.example',
  ]) {
    assert.equal(P.isReservedTestEmailAddress_(value), true, value);
  }
  assert.equal(P.isReservedTestEmailAddress_('a@tenant.' + 'example.com'), false);
});

test('the sender display name rejects CR/LF and over-long values', () => {
  assert.equal(P.isValidEmailFromName_('Piedmont Demo Rentals'), true);
  assert.equal(P.isValidEmailFromName_('Bad\r\nName'), false);
  assert.equal(P.isValidEmailFromName_(''), false);
  assert.equal(P.isValidEmailFromName_('a'.repeat(101)), false);
  assert.equal(P.isValidEmailFromName_('a'.repeat(100)), true);
});

test('evidence masks the recipient and never returns the raw value', () => {
  const masked = P.maskNotificationRecipient_('EMAIL', 'tenant001@rent-fixture.test');
  assert.equal(masked, 'te***@rent-fixture.test');
  assert.equal(masked.includes('tenant001'), false);
});
