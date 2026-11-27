import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

function copyTree(src, dst) {
  mkdirSync(dst, { recursive: true });
  for (const entry of readdirSync(src)) {
    const srcPath = join(src, entry);
    const dstPath = join(dst, entry);
    const st = statSync(srcPath);
    if (st.isDirectory()) {
      copyTree(srcPath, dstPath);
    } else {
      copyFileSync(srcPath, dstPath);
    }
  }
}

try {
  const root = process.cwd();
  const uiDist = join(root, 'dist', 'ui', 'index.html');
  const serverDist = join(root, 'dist', 'server', 'index.mjs');
  const preInvocationDist = join(root, 'dist', 'hooks', 'pre-invocation.mjs');
  const sessionStartDist = join(root, 'dist', 'hooks', 'session-start.mjs');
  const templateDir = join(root, 'plugin-template');

  if (!existsSync(uiDist)) {
    throw new Error(`Missing UI bundle: ${uiDist}. Run "npm run build" first.`);
  }
  if (!existsSync(serverDist)) {
    throw new Error(`Missing server bundle: ${serverDist}. Run "npm run build" first.`);
  }
  if (!existsSync(preInvocationDist) || !existsSync(sessionStartDist)) {
    throw new Error('Missing hook bundles in dist/hooks/. Run "npm run build" first.');
  }

  const releaseRoot = resolve(root, 'release');
  const stageDir = join(releaseRoot, 'agy-tavern');
  const zipPath = join(releaseRoot, 'agy-tavern-plugin.zip');

  if (existsSync(stageDir)) {
    rmSync(stageDir, { recursive: true, force: true });
  }
  if (existsSync(zipPath)) {
    rmSync(zipPath, { force: true });
  }

  mkdirSync(stageDir, { recursive: true });
  copyTree(templateDir, stageDir);

  mkdirSync(join(stageDir, 'dist', 'ui'), { recursive: true });
  mkdirSync(join(stageDir, 'dist', 'server'), { recursive: true });
  mkdirSync(join(stageDir, 'dist', 'hooks'), { recursive: true });
  copyFileSync(uiDist, join(stageDir, 'dist', 'ui', 'index.html'));
  copyFileSync(serverDist, join(stageDir, 'dist', 'server', 'index.mjs'));
  copyFileSync(preInvocationDist, join(stageDir, 'dist', 'hooks', 'pre-invocation.mjs'));
  copyFileSync(sessionStartDist, join(stageDir, 'dist', 'hooks', 'session-start.mjs'));

  if (process.platform === 'win32') {
    execFileSync(
      'powershell',
      [
        '-NoProfile',
        '-Command',
        `Compress-Archive -Path '${stageDir}' -DestinationPath '${zipPath}' -Force`,
      ],
      { stdio: 'inherit' },
    );
  } else {
    execFileSync('zip', ['-rq', 'agy-tavern-plugin.zip', 'agy-tavern'], {
      cwd: releaseRoot,
      stdio: 'inherit',
    });
  }

  const sizeKb = (statSync(zipPath).size / 1024).toFixed(1);
  console.log(`Packed AgyTavern plugin ZIP: ${zipPath} (${sizeKb} KB)`);
} catch (err) {
  console.error('PACK_ERROR:', err);
  process.exit(1);
}
