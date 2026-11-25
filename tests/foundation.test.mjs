import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { owner, plain, root, runtime, sourceFiles } from './helpers/apps-script.mjs';

const pkg = JSON.parse(readFileSync(`${root}package.json`, 'utf8'));
const publicEndpoints = sourceFiles.flatMap(path =>
  [...readFileSync(`${root}${path}`, 'utf8').matchAll(/^function (\w+)\(/gm)]
    .map(match => match[1]).filter(name => !name.endsWith('_')));

test('all public endpoints are named RPC functions', () => {
  const names = publicEndpoints.sort();
  assert.ok(names.includes('doGet'));
  assert.ok(names.includes('getHealth'));
  assert.ok(names.includes('getSchemaVersion'));
  assert.ok(names.includes('validateId'));
  assert.ok(names.includes('importData'));
  assert.ok(names.includes('initializeTabs'));
  assert.ok(names.includes('createBackup'));
  assert.ok(names.includes('verifyBackup'));
  assert.ok(names.includes('getReconciliationReport'));
  assert.ok(names.includes('listTenants'));
  assert.ok(names.includes('saveTenant'));
  assert.ok(names.includes('listLeases'));
  assert.ok(names.includes('saveLease'));
  assert.ok(names.length >= 23, 'INC-02 adds more than 23 public endpoints');
});

for (const environment of ['DEV', 'PROD']) {
  test(`${environment} owner sees a versioned health response with delivery disabled`, () => {
    const { context, calls } = runtime({ properties: { APP_ENV: environment, SHEET_ID: 'private-workbook' } });
    assert.deepEqual(plain(context.getHealth()), {
      status: 'OK', version: pkg.version, environment,
      dryRun: true, liveSendEnabled: false, emailEnabled: false, smsEnabled: false,
      deliveryMode: 'DISABLED',
      smsDeliveryMode: 'DISABLED',
      smsKillSwitch: true,
      smsBrandClass: 'NOT_CONFIGURED',
      smsBrandClassVerified: false,
      smsRegistrationConfigured: false,
      smsBalanceConfigured: false,
      smsConsentSync: 'NOT_CONFIGURED',
      smsCaps: {
        maxRecipientsPerRun: 50,
        maxSegmentsPerRun: 100,
        maxRecipientsPerDay: 75,
        maxSegmentsPerDay: 150,
        maxSegmentsPerMonth: 450,
        monthlyBudgetUsd: 15,
        minBalanceUsd: 5,
      },
    });
    assert.deepEqual(calls.privileged, []);
  });
}

test('owner page evaluates the template only after authorization', () => {
  const { context, calls, output } = runtime();
  assert.equal(context.doGet({ parameter: { ADMIN_EMAIL: 'attacker@foundation.test' } }), output);
  assert.deepEqual(calls.templates, ['ui/Index']);
  assert.equal(calls.evaluations, 1);
  assert.equal(calls.health.version, pkg.version);
  assert.equal(calls.meta.name, 'viewport');
  assert.deepEqual(calls.frameModes, [], 'framing mode must not be widened');
  assert.deepEqual(calls.privileged, []);
});

for (const [label, options] of [
  ['anonymous caller', { active: '' }],
  ['non-owner caller under the owner identity', { active: 'outside@foundation.test' }],
  ['wrong deployment identity', { effective: 'other@foundation.test' }],
  ['blank deployment identity', { effective: '' }],
  ['identity unavailable', { identityError: true }],
  ['owner not configured', { properties: { ADMIN_EMAIL: '' } }],
  ['placeholder owner', { properties: { ADMIN_EMAIL: 'REPLACE_WITH_DEV_OWNER_EMAIL' } }],
]) {
  test(`all public endpoints deny ${label} without rendering or accessing data`, () => {
    const { context, calls } = runtime(options);
    for (const name of publicEndpoints) {
      assert.throws(() => context[name](), /^Error: Access denied\.$/);
    }
    assert.deepEqual(calls.templates, []);
    assert.deepEqual(calls.privileged, []);
  });
}

test('owner comparison tolerates case and surrounding whitespace', () => {
  const { context } = runtime({ active: ` ${owner.toUpperCase()} ` });
  assert.equal(context.getHealth().status, 'OK');
});

test('execute-as-owner deployment never treats the effective user as the visitor', () => {
  // Google returns a blank active email for non-developer visitors in an
  // "execute as me" web app, while getEffectiveUser() is always the owner.
  // The effective identity alone must therefore never authorize a request.
  const { context, calls } = runtime({ active: '', effective: owner });
  for (const name of publicEndpoints) {
    assert.throws(() => context[name](), /^Error: Access denied\.$/);
  }
  assert.deepEqual(calls.templates, []);
  assert.deepEqual(calls.privileged, []);
});

for (const properties of [
  { APP_ENV: undefined }, { APP_ENV: '' }, { APP_ENV: 'STAGING' },
  { APP_ENV: '<script>bad</script>' },
  { LIVE_SEND_ENABLED: 'true' }, { EMAIL_ENABLED: 'true' }, { SMS_ENABLED: 'true' },
  { FEE_AUTO_POST_ENABLED: 'true' }, { DRY_RUN_DEFAULT: 'false' },
  { EMAIL_ENABLED: 'FALSE' }, { SMS_ENABLED: '' }, { DRY_RUN_DEFAULT: false },
]) {
  test(`invalid or unsafe configuration fails closed: ${JSON.stringify(properties)}`, () => {
    const { context, calls } = runtime({ properties });
    for (const name of publicEndpoints) {
      assert.throws(() => context[name]());
    }
    assert.deepEqual(calls.templates, []);
    assert.deepEqual(calls.privileged, []);
  });
}

test('both committed environment inventories use exact send-disabled property strings', () => {
  for (const environment of ['dev', 'prod']) {
    const properties = JSON.parse(readFileSync(`${root}config/${environment}.script-properties.json.example`, 'utf8'));
    const { context } = runtime({ properties: { ...properties, ADMIN_EMAIL: owner } });
    assert.equal(context.getHealth().environment, environment.toUpperCase());
    for (const flag of ['LIVE_SEND_ENABLED', 'EMAIL_ENABLED', 'SMS_ENABLED', 'FEE_AUTO_POST_ENABLED']) {
      assert.equal(properties[flag], 'false');
    }
    assert.equal(properties.DRY_RUN_DEFAULT, 'true');
  }
});

test('manifest requests spreadsheet, drive file, and identity scopes', () => {
  const manifest = JSON.parse(readFileSync(`${root}src/appsscript.json`, 'utf8'));
  assert.deepEqual(manifest.webapp, { access: 'MYSELF', executeAs: 'USER_DEPLOYING' });
  assert.equal(manifest.runtimeVersion, 'V8');
  assert.ok(manifest.oauthScopes.includes('https://www.googleapis.com/auth/userinfo.email'));
  assert.ok(manifest.oauthScopes.includes('https://www.googleapis.com/auth/spreadsheets'));
  assert.equal(manifest.executionApi, undefined);
});

test('UI script block does not use HTML-escaped scriptlets', () => {
  // <?= ?> HTML-escapes its output, which turns JSON quotes into entities and
  // breaks the deployed page's JavaScript. Script-context data must use <?!= ?>.
  const html = readFileSync(`${root}src/ui/Index.html`, 'utf8');
  const scriptBlock = html.slice(html.indexOf('<script>'), html.lastIndexOf('</script>'));
  assert.equal(scriptBlock.includes('<?='), false);
  assert.ok(scriptBlock.includes('<?!='));
});

test('rendered UI script block is syntactically valid', () => {
  const html = readFileSync(`${root}src/ui/Index.html`, 'utf8');
  const scriptBlock = html.slice(html.indexOf('<script>') + '<script>'.length, html.lastIndexOf('</script>'));
  const token = "<?!= JSON.stringify(health).replace(/</g, '\\\\u003c') ?>";
  const health = {
    status: 'OK', version: pkg.version, environment: 'DEV',
    dryRun: true, liveSendEnabled: false, emailEnabled: false, smsEnabled: false,
  };
  const rendered = scriptBlock.split(token).join(JSON.stringify(health).replace(/</g, '\\u003c'));
  assert.equal(rendered.includes('<?'), false, 'all template tokens must resolve');
  assert.doesNotThrow(() => new vm.Script(rendered));
});
