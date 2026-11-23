import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { root } from './helpers/apps-script.mjs';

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
      'src/services/LateFee.gs', 'src/services/Reconciliation.gs',
      'src/services/Dashboard.gs', 'src/notifications/Calendar.gs',
      'src/notifications/Settings.gs', 'src/notifications/Templates.gs',
      'src/notifications/Idempotency.gs', 'src/notifications/Eligibility.gs',
      'src/notifications/Dispatcher.gs', 'src/notifications/TriggerInstaller.gs',
      'src/ui/Index.html',
    ].sort());
  }
});
