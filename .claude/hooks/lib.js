// Shared helpers for the FreePark Claude Code hooks (plain Node, no deps,
// runs on Windows, macOS and Linux).
const path = require('path');

function readHookInput() {
  return new Promise((resolve) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => { data += chunk; });
    process.stdin.on('end', () => {
      try { resolve(JSON.parse(data || '{}')); } catch { resolve({}); }
    });
  });
}

function projectRoot(input) {
  return process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();
}

/** Repo-relative POSIX path, or null when the file is outside the project. */
function relativePath(root, file) {
  if (!file) return null;
  const rel = path.relative(root, path.resolve(root, file));
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return rel.split(path.sep).join('/');
}

/** Block (PreToolUse/Stop) or report back to Claude (PostToolUse). */
function feedback(message) {
  process.stderr.write(message.trim() + '\n');
  process.exit(2);
}

module.exports = { readHookInput, projectRoot, relativePath, feedback };
