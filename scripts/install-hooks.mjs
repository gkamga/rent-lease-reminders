import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const result = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: root, encoding: 'utf8' });
if (result.status === 0 && result.stdout.trim() === root.replace(/\/$/, '')) {
  const install = spawnSync('git', ['config', '--local', 'core.hooksPath', '.githooks'], { cwd: root });
  if (install.status !== 0) {
    throw new Error('Could not install commit safeguards. Run npm run prepare in a writable checkout.');
  }
  console.log('Commit safeguards installed.');
} else {
  console.log('Source archive: initialize a Git repository, then run npm run prepare.');
}
