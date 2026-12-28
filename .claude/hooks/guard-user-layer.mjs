#!/usr/bin/env node

/**
 * guard-user-layer.mjs — Claude Code PreToolUse hook
 *
 * Enforces DATA_CONTRACT.md for agent tool calls:
 *   - file tools may not write User Layer files inside the repo;
 *   - file tools may not write outside the repo, except the OS temp dir
 *     (session scratchpad) and ~/.claude (agent memory);
 *   - shell commands may not write User Layer or out-of-repo paths, or run
 *     winget install/upgrade/uninstall (and aliases);
 *   - MCP connector "send" tools (send_draft, send_email, ...) are refused.
 *
 * Reading the User Layer stays allowed, and so do the supported npm/node
 * pipeline commands that own User Layer writes (scan-and-rank, merge, verify).
 *
 * Protocol: JSON on stdin; exit 2 with a reason on stderr blocks the call.
 */

import { readFileSync } from 'fs';
import { homedir, tmpdir } from 'os';
import { isAbsolute, relative, resolve } from 'path';
import { fileURLToPath } from 'url';

const FILE_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit']);
const SHELL_TOOLS = new Set(['Bash', 'PowerShell']);

// Repo-relative, lower-case, forward slashes. Mirrors DATA_CONTRACT.md and .gitignore.
const USER_LAYER_PATTERNS = [
  /^cv(-[^/]+)?\.md$/,
  /^article-digest\.md$/,
  /^portals\.yml$/,
  /^config\/(profile(-[^/]+)?|scoring|jobfinder-rules|email|candidate-context)\.yml$/,
  /^modes\/_profile\.md$/,
  /^(data|reports|output|jds|interview-prep|backups)\//,
  /^batch\/(tracker-additions\/|logs\/|batch-state\.tsv$|batch-input\.tsv$)/,
];

// Same set, matched as a path token inside a shell command.
const USER_LAYER_TOKEN = new RegExp(
  String.raw`(^|[\s"'=(])(\.[\\/])?(` +
    String.raw`cv(-[\w.-]+)?\.md|article-digest\.md|portals\.yml|` +
    String.raw`config[\\/](profile(-[\w.-]+)?|scoring|jobfinder-rules|email|candidate-context)\.yml|` +
    String.raw`modes[\\/]_profile\.md|` +
    String.raw`(data|reports|output|jds|interview-prep|backups)[\\/]|` +
    String.raw`batch[\\/](tracker-additions|logs)[\\/]|batch[\\/]batch-(state|input)\.tsv` +
    String.raw`)`,
  'i',
);

const SHELL_WRITE = new RegExp(
  [
    String.raw`(^|[^0-9&>=-])>>?(?!&)`, // > or >> redirection, not 2>, >&, => or ->
    String.raw`\b(tee|rm|rmdir|mv|cp|touch|truncate|dd|install|ln|del|erase|ren|move|copy|mkdir)\b`,
    String.raw`\bsed\b[^|;&]*\s-i`,
    String.raw`\b(Set-Content|Add-Content|Out-File|Clear-Content|Remove-Item|Move-Item|Copy-Item|New-Item|Rename-Item)\b`,
    String.raw`\b(writeFile|appendFile|rmSync|unlink|renameSync|copyFile)`,
  ].join('|'),
  'i',
);

// Command position only (line start, after ; & | ( or a quote), so commit
// messages and docs that mention winget are not blocked.
const WINGET_MUTATION = /(^|[;&|(`"']\s*)(&\s*)?winget(\.exe)?\s+(install|add|upgrade|update|uninstall|remove|rm)\b/im;
const SEND_DRAFT = /\bsend[_-]?draft\b/i;
// Connector tools such as mcp__<gmail>__send_draft / send_email.
const MCP_SEND = /^mcp__.*__(.*[_-])?send([_-].*)?$/i;
const PARENT_TRAVERSAL = /(^|[\s"'=(])\.\.([\\/]|$)/;
const ABSOLUTE_PATH = /(?:[A-Za-z]:[\\/]|(?<![\w.])\/(?:[a-z]\/|Users\/|home\/))[^\s"'|;&<>()]*/g;

function normalize(p) {
  return resolve(p).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

// Git Bash style /c/... to C:/...
function fromGitBash(p) {
  const m = /^\/([a-z])\/(.*)$/i.exec(p);
  return m ? `${m[1]}:/${m[2]}` : p;
}

function isWithin(child, parent) {
  return child === parent || child.startsWith(`${parent}/`);
}

export function evaluate(input, options = {}) {
  const root = normalize(options.root ?? process.env.CLAUDE_PROJECT_DIR ?? input.cwd ?? process.cwd());
  const allowedOutside = (options.allowedOutside ?? [tmpdir(), `${homedir()}/.claude`]).map(normalize);
  const tool = input.tool_name;
  const args = input.tool_input ?? {};

  if (MCP_SEND.test(tool ?? '')) {
    return `${tool} is prohibited (CLAUDE.md: never send email or submit for the user; create an unsent draft only).`;
  }

  const classify = (rawPath) => {
    const abs = normalize(isAbsolute(rawPath) ? rawPath : resolve(input.cwd ?? root, rawPath));
    if (isWithin(abs, root)) {
      const rel = abs === root ? '' : abs.slice(root.length + 1);
      return USER_LAYER_PATTERNS.some((re) => re.test(rel)) ? `User Layer file (${rel})` : null;
    }
    if (allowedOutside.some((dir) => isWithin(abs, dir))) return null;
    return `path outside the repository (${abs})`;
  };

  if (FILE_TOOLS.has(tool)) {
    const target = args.file_path ?? args.notebook_path;
    if (!target) return null;
    const problem = classify(target);
    return problem ? `${tool} blocked: ${problem}. DATA_CONTRACT.md keeps the User Layer and other projects read-only for agents.` : null;
  }

  if (SHELL_TOOLS.has(tool)) {
    const command = String(args.command ?? '');
    if (WINGET_MUTATION.test(command)) {
      return 'winget install/upgrade/uninstall is blocked in this repository; ask the user to run it.';
    }
    if (SEND_DRAFT.test(command)) {
      return 'send_draft is prohibited (CLAUDE.md: never send email for the user).';
    }
    if (!SHELL_WRITE.test(command)) return null;

    if (USER_LAYER_TOKEN.test(command)) {
      return `${tool} blocked: command writes and references a User Layer path. Use the supported pipeline scripts instead.`;
    }
    if (PARENT_TRAVERSAL.test(command)) {
      return `${tool} blocked: command writes and references a path outside the repository (..).`;
    }
    for (const match of command.matchAll(ABSOLUTE_PATH)) {
      const problem = classify(fromGitBash(match[0]));
      if (problem) return `${tool} blocked: command writes and references a ${problem}.`;
    }
  }

  return null;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let input;
  try {
    input = JSON.parse(readFileSync(0, 'utf-8'));
  } catch {
    process.exit(0); // Malformed hook input: do not break the session.
  }
  const reason = evaluate(input);
  if (reason) {
    process.stderr.write(`${reason}\n`);
    process.exit(2);
  }
}
