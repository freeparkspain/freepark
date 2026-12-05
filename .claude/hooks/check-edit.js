// PostToolUse hook (Edit/Write/MultiEdit): fast convention checks on the text
// that was just written. Exit 2 = findings are shown to Claude to fix.
//  - TypeScript: no explicit `any` (CLAUDE.md: strict TypeScript, no `any`).
//  - shared/: must run on every React Native JS engine — no regex look-behind,
//    no logical assignment operators.
const { readHookInput, projectRoot, relativePath, feedback } = require('./lib');

function writtenText(toolName, toolInput) {
  if (toolName === 'Write') return toolInput.content || '';
  if (toolName === 'Edit') return toolInput.new_string || '';
  if (toolName === 'MultiEdit') return (toolInput.edits || []).map((e) => e.new_string || '').join('\n');
  return '';
}

function stripComments(line, state) {
  let out = '';
  let i = 0;
  while (i < line.length) {
    if (state.inBlock) {
      const end = line.indexOf('*/', i);
      if (end === -1) return out;
      state.inBlock = false;
      i = end + 2;
    } else if (line.startsWith('/*', i)) {
      state.inBlock = true;
      i += 2;
    } else if (line.startsWith('//', i)) {
      return out;
    } else {
      out += line[i];
      i += 1;
    }
  }
  return out;
}

const STRINGS = /'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`/g;
const EXPLICIT_ANY = /(:\s*any(\[\])?\s*([\]),;=|&>}]|$)|\bas\s+any\b|[<,]\s*any(\[\])?\s*>)/;
const LOOK_BEHIND = /\(\?<[=!]/;
const LOGICAL_ASSIGN = /(&&|\|\||\?\?)=/;

(async () => {
  const input = await readHookInput();
  const toolInput = input.tool_input || {};
  const root = projectRoot(input);
  const rel = relativePath(root, toolInput.file_path);
  if (!rel || rel.includes('node_modules/') || !/\.(ts|tsx)$/.test(rel) || rel.endsWith('.d.ts')) {
    process.exit(0);
  }
  const text = writtenText(input.tool_name, toolInput);
  if (!text) process.exit(0);

  const inShared = rel.startsWith('shared/');
  const findings = [];
  const state = { inBlock: false };
  text.split(/\r?\n/).forEach((raw, index) => {
    const code = stripComments(raw, state);
    const noStrings = code.replace(STRINGS, '""');
    const where = `line ${index + 1} of the written text: ${raw.trim().slice(0, 120)}`;
    if (EXPLICIT_ANY.test(noStrings)) findings.push(`explicit \`any\` — ${where}`);
    if (inShared && LOOK_BEHIND.test(code)) findings.push(`regex look-behind in shared/ (not supported on every RN engine) — ${where}`);
    if (inShared && LOGICAL_ASSIGN.test(noStrings)) findings.push(`logical assignment (&&= ||= ??=) in shared/ — ${where}`);
  });

  if (findings.length) {
    feedback(
      `FreePark convention check for ${rel}:\n- ${findings.join('\n- ')}\n` +
      'Fix these now (use a precise type / unknown + narrowing; rewrite without look-behind or logical assignment). ' +
      'If an `any` was already there before your change and is out of scope, leave it and mention it in your report.',
    );
  }
  process.exit(0);
})();
