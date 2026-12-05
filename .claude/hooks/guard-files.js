// PreToolUse hook (Edit/Write/MultiEdit/NotebookEdit): blocks edits that must
// never be made by hand in FreePark. Exit 2 = blocked, the reason goes to Claude.
const path = require('path');
const { readHookInput, projectRoot, relativePath, feedback } = require('./lib');

const RULES = [
  {
    test: (rel, base) => /^\.env(\..+)?$/.test(base) && !base.endsWith('.example'),
    why: 'Secret files (.env*) are owned by the project owner. Change the matching *.example file and tell the owner which variable to set.',
  },
  {
    test: (rel) => /^data\/osm\/.+\.json$/.test(rel),
    why: 'data/osm/*.json is a generated OSM snapshot. Rebuild it with scripts/build_parking_snapshot.py (see .claude/agents/data-sources.md) — never edit it by hand.',
  },
  {
    test: (rel, base) => base === 'package-lock.json',
    why: 'Lockfiles change only through npm (npm install / npm ci / npx expo install).',
  },
];

(async () => {
  const input = await readHookInput();
  const toolInput = input.tool_input || {};
  const root = projectRoot(input);
  const rel = relativePath(root, toolInput.file_path || toolInput.notebook_path);
  if (!rel) process.exit(0);
  const base = path.posix.basename(rel);
  const hit = RULES.find((rule) => rule.test(rel, base));
  if (hit) feedback(`Blocked edit of ${rel}: ${hit.why}`);
  process.exit(0);
})();
