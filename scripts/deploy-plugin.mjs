import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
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
  const targetDir = resolve(
    process.argv[2] || join(homedir(), '.gemini', 'config', 'plugins', 'agy-tavern'),
  );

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

  mkdirSync(targetDir, { recursive: true });
  copyTree(templateDir, targetDir);

  const targetDistDir = join(targetDir, 'dist');
  if (existsSync(targetDistDir)) {
    rmSync(targetDistDir, { recursive: true, force: true });
  }
  mkdirSync(join(targetDistDir, 'ui'), { recursive: true });
  mkdirSync(join(targetDistDir, 'server'), { recursive: true });
  mkdirSync(join(targetDistDir, 'hooks'), { recursive: true });

  copyFileSync(uiDist, join(targetDistDir, 'ui', 'index.html'));
  copyFileSync(serverDist, join(targetDistDir, 'server', 'index.mjs'));
  copyFileSync(preInvocationDist, join(targetDistDir, 'hooks', 'pre-invocation.mjs'));
  copyFileSync(sessionStartDist, join(targetDistDir, 'hooks', 'session-start.mjs'));

  console.log(`Deployed AgyTavern plugin bundle to: ${targetDir}`);
} catch (err) {
  console.error('DEPLOY_ERROR:', err);
  process.exit(1);
}
