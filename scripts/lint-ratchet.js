#!/usr/bin/env node
// Lint ratchet: runs ESLint on the WHOLE project (`npm run lint` / `expo lint`
// only covers app/ and components/) and fails only when the number of errors
// grows above the known baseline. Used by CI and by the qa-tester agent.
//
// Lower ERROR_BUDGET whenever pre-existing errors are fixed — never raise it.
const { spawnSync } = require('child_process');

const ERROR_BUDGET = 40; // baseline December 2026 (mostly React Compiler rules)

const res = spawnSync('npx eslint . --format json', {
  encoding: 'utf8',
  shell: true, // npx is npx.cmd on Windows
  maxBuffer: 64 * 1024 * 1024,
});

let report;
try {
  report = JSON.parse(res.stdout);
} catch {
  process.stderr.write(`ESLint did not produce a JSON report.\n${res.stdout}\n${res.stderr}\n`);
  process.exit(2);
}

let errors = 0;
let warnings = 0;
const lines = [];
for (const file of report) {
  errors += file.errorCount;
  warnings += file.warningCount;
  if (file.errorCount > 0) {
    const rel = file.filePath.replace(process.cwd(), '').replace(/^[\\/]/, '');
    const rules = [...new Set(file.messages.filter((m) => m.severity === 2).map((m) => m.ruleId))].join(', ');
    lines.push(`  ${String(file.errorCount).padStart(3)}  ${rel}  (${rules})`);
  }
}

process.stdout.write(`${lines.join('\n')}\n\nESLint: ${errors} errors, ${warnings} warnings (error budget ${ERROR_BUDGET})\n`);
if (errors > ERROR_BUDGET) {
  process.stderr.write(`Lint errors grew from ${ERROR_BUDGET} to ${errors}. Fix the new errors in the files you changed.\n`);
  process.exit(1);
}
if (errors < ERROR_BUDGET) {
  process.stdout.write(`Nice — fewer errors than the budget. Lower ERROR_BUDGET in scripts/lint-ratchet.js to ${errors}.\n`);
}
