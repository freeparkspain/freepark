// Stop hook: before the lead answers the owner, run the fast checks for any
// uncommitted code changes (app: tsc + Jest; backend/shared: backend tsc).
// Exit 2 = failures are sent back to Claude, which keeps working to fix them.
// Results are cached per set of changed files, so an unchanged tree is not
// re-checked every turn. Backend Vitest, lint and builds run in CI / qa-tester.
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { readHookInput, projectRoot, feedback } = require('./lib');

const CODE_FILE = /\.(ts|tsx|js|jsx|mjs|cjs)$/;
const IGNORED = /^(\.claude\/|data\/|node_modules\/|backend\/node_modules\/|dist\/|backend\/dist\/)/;
const MAX_OUTPUT = 4000;

function changedFiles(root) {
  const res = spawnSync('git', ['status', '--porcelain', '-uall'], { cwd: root, encoding: 'utf8' });
  if (res.status !== 0) return [];
  return res.stdout
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => line.slice(3).split(' -> ').pop().replace(/^"|"$/g, ''))
    .filter((file) => CODE_FILE.test(file) && !IGNORED.test(file));
}

function signature(root, files) {
  const hash = crypto.createHash('sha1');
  for (const file of files.slice().sort()) {
    let stamp = 'deleted';
    try {
      const st = fs.statSync(path.join(root, file));
      stamp = `${st.size}:${st.mtimeMs}`;
    } catch { /* deleted file */ }
    hash.update(`${file}|${stamp}\n`);
  }
  return hash.digest('hex');
}

function cachePath(root) {
  const key = crypto.createHash('sha1').update(root.toLowerCase()).digest('hex').slice(0, 12);
  return path.join(os.tmpdir(), `freepark-verify-${key}.json`);
}

function run(label, command, cwd) {
  const res = spawnSync(command, { cwd, shell: true, encoding: 'utf8', env: { ...process.env, CI: 'true' } });
  if (res.status === 0) return null;
  const output = `${res.stdout || ''}\n${res.stderr || ''}`.trim();
  const tail = output.length > MAX_OUTPUT ? '…' + output.slice(-MAX_OUTPUT) : output;
  return `### ${label} failed (\`${command}\`)\n${tail}`;
}

(async () => {
  const input = await readHookInput();
  if (input.stop_hook_active) process.exit(0); // never loop
  const root = projectRoot(input);
  const files = changedFiles(root);
  if (!files.length) process.exit(0);

  const sig = signature(root, files);
  const cacheFile = cachePath(root);
  try {
    const cached = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    if (cached.sig === sig && cached.ok) process.exit(0);
  } catch { /* no cache yet */ }

  const appChanged = files.some((f) => !f.startsWith('backend/'));
  const backendChanged = files.some((f) => f.startsWith('backend/') || f.startsWith('shared/'));
  const backendDir = path.join(root, 'backend');
  const missing = [];
  if (appChanged && !fs.existsSync(path.join(root, 'node_modules'))) missing.push('`npm ci` (repo root)');
  if (backendChanged && !fs.existsSync(path.join(backendDir, 'node_modules'))) missing.push('`npm ci` in backend/');
  if (missing.length) {
    feedback(
      `Code changed but dependencies are not installed, so the automatic checks could not run. ` +
      `Run ${missing.join(' and ')} and then run the checks (npx tsc --noEmit -p . ; npx jest --ci ; ` +
      'cd backend && npm run typecheck) — or tell the owner the checks were skipped.',
    );
  }

  const failures = [];
  if (appChanged) {
    failures.push(run('App type check', 'npx tsc --noEmit -p .', root));
    failures.push(run('Jest', 'npx jest --ci --silent', root));
  }
  if (backendChanged) failures.push(run('Backend type check', 'npm run typecheck', backendDir));
  const problems = failures.filter(Boolean);

  try { fs.writeFileSync(cacheFile, JSON.stringify({ sig, ok: problems.length === 0 })); } catch { /* ignore */ }
  if (problems.length) {
    feedback(
      'Automatic FreePark checks failed for the uncommitted changes:\n\n' + problems.join('\n\n') +
      '\n\nFix these before answering (delegate to the owning agent if needed), ' +
      'or explain to the owner exactly what is still failing and why.',
    );
  }
  process.exit(0);
})();
