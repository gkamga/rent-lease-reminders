import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { root, sourceFiles } from './helpers/apps-script.mjs';

test('clasp starts with the audited dependency overrides', () => {
  const result = spawnSync(`${root}node_modules/.bin/clasp`, ['--version'], { cwd: root, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const pkg = JSON.parse(readFileSync(`${root}package.json`, 'utf8'));
  assert.equal(result.stdout.trim(), pkg.devDependencies['@google/clasp']);
});

test('both isolated clasp targets upload only the application source', () => {
  const examples = ['.clasp.json.example', '.clasp.prod.json.example'];
  const configs = examples.map(path => JSON.parse(readFileSync(`${root}${path}`, 'utf8')));
  assert.notEqual(configs[0].scriptId, configs[1].scriptId);
  for (const path of examples) {
    const result = spawnSync(`${root}node_modules/.bin/clasp`, [
      '--project', path, '--json', 'show-file-status',
    ], { cwd: root, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout).filesToPush.sort(), [
      'src/appsscript.json', 'src/Code.gs', 'src/config/Config.gs',
      'src/security/Auth.gs', 'src/services/Schema.gs', 'src/services/Storage.gs',
      'src/services/Import.gs', 'src/services/Backup.gs', 'src/services/DateTime.gs',
      'src/services/Validation.gs', 'src/services/TenantLease.gs',
      'src/services/LedgerMath.gs', 'src/services/RentLedger.gs',
      'src/services/LateFee.gs', 'src/services/OutstandingRent.gs', 'src/services/Reconciliation.gs',
      'src/services/Dashboard.gs', 'src/services/Operations.gs', 'src/services/Reporting.gs',
      'src/notifications/Calendar.gs',
      'src/notifications/Settings.gs', 'src/notifications/SmsSettings.gs',
      'src/notifications/SmsAdapter.gs', 'src/notifications/Templates.gs',
      'src/notifications/Idempotency.gs', 'src/notifications/Eligibility.gs',
      'src/notifications/Dispatcher.gs', 'src/notifications/TriggerInstaller.gs',
      'src/notifications/EmailSettings.gs', 'src/notifications/EmailAdapter.gs',
      'src/notifications/EmailPlanner.gs', 'src/notifications/EmailDispatcher.gs',
      'src/notifications/EmailTesting.gs', 'src/notifications/SmsTemplates.gs',
      'src/notifications/SmsPlanner.gs', 'src/notifications/SmsDispatcher.gs',
      'src/notifications/SmsStatus.gs',
      'src/ui/Index.html',
    ].sort());
  }
});

test('INC-07/INC-08: email and SMS providers are confined to their adapter modules', () => {
  for (const path of sourceFiles) {
    const source = readFileSync(`${root}${path}`, 'utf8');
    if (path.endsWith('/EmailAdapter.gs')) {
      assert.ok(source.includes('MailApp.sendEmail'), 'the email adapter is the provider boundary');
    } else {
      assert.equal(/\bMailApp\b/.test(source), false,
        `${path} must not reference MailApp`);
    }
    if (path.endsWith('/SmsAdapter.gs')) {
      assert.ok(source.includes('UrlFetchApp'), 'the SMS adapter is the transport boundary');
      assert.ok(source.includes('api.twilio.com'), 'the SMS adapter is the Twilio boundary');
    } else {
      for (const forbidden of ['UrlFetchApp', 'Twilio', 'twilio', 'api.twilio.com']) {
        assert.equal(source.includes(forbidden), false,
          `${path} must not reference ${forbidden}`);
      }
    }
    assert.equal(source.includes('GmailApp'), false,
      `${path} must not reference GmailApp`);
    assert.equal(/function\s+doPost\b/.test(source), false,
      `${path} must not define a public webhook entry point`);
  }
});

test('INC-07: the manifest adds only script.send_mail to the accepted scopes', () => {
  const manifest = JSON.parse(readFileSync(`${root}src/appsscript.json`, 'utf8'));
  assert.deepEqual(manifest.oauthScopes.slice().sort(), [
    'https://www.googleapis.com/auth/drive.file',
    'https://www.googleapis.com/auth/script.locale',
    'https://www.googleapis.com/auth/script.scriptapp',
    'https://www.googleapis.com/auth/script.send_mail',
    'https://www.googleapis.com/auth/spreadsheets',
    'https://www.googleapis.com/auth/userinfo.email',
  ]);
  assert.equal(manifest.executionApi, undefined);
  assert.equal(manifest.webapp.access, 'MYSELF');
});
