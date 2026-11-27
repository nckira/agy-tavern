import { execFileSync } from 'node:child_process';

function run(cmd, args) {
  execFileSync(cmd, args, { stdio: 'inherit', shell: process.platform === 'win32' });
}

function capture(cmd, args) {
  return execFileSync(cmd, args, {
    encoding: 'utf-8',
    shell: process.platform === 'win32',
  }).trim();
}

try {
  const customMsg = process.argv.slice(2).join(' ').trim();
  const commitMsg = customMsg || 'chore: sync AgyTavern updates';

  run('npm', ['run', 'typecheck']);
  run('npm', ['run', 'build']);
  run('npm', ['run', 'deploy:plugin']);
  run('npm', ['test']);

  const status = capture('git', ['status', '--porcelain']);
  if (!status) {
    console.log('Already up to date, nothing to commit.');
    run('git', ['push']);
    process.exit(0);
  }

  run('git', ['add', '-A']);
  run('git', ['commit', '-m', commitMsg]);
  run('git', ['push']);
  console.log('Synced AgyTavern updates to GitHub.');
} catch (err) {
  console.error('SYNC_ERROR:', err);
  process.exit(1);
}
