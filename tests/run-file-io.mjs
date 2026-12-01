import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const suites = {
  server: [
    'git-file-io', 'history-file-io', 'preview-file-io',
    'asset-http-file-io', 'history-lifecycle', 'git-patch-roundtrip',
    'history-branch-file-io', 'git-file-metadata', 'queue-file-receipts'
  ],
  browser: [
    'browser/attachments', 'browser/export',
    'browser/attachment-recovery', 'browser/bridge-attachments', 'browser/history-export',
    'browser/queued-file-io', 'browser/review-file-transfer', 'browser/offline-export-file',
    'browser/terminal-file-output'
  ]
};

const suite = process.argv[2] ?? 'all';
if (suite !== 'all' && !Object.hasOwn(suites, suite)) {
  console.error('Usage: node tests/run-file-io.mjs [server|browser|all]');
  process.exitCode = 2;
} else {
  const cases = suite === 'all' ? [...suites.server, ...suites.browser] : suites[suite];
  const files = cases.map(name => fileURLToPath(new URL(name + '.test.mjs', import.meta.url)));
  const result = spawnSync(process.execPath, ['--test', '--test-concurrency=4', ...files], {stdio: 'inherit'});
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}
