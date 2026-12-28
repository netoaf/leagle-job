import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluate } from '../.claude/hooks/guard-user-layer.mjs';

const root = '/repo/leagle-job';
const opts = { root, allowedOutside: ['/tmp'] };
const run = (tool_name, tool_input) => evaluate({ tool_name, tool_input, cwd: root }, opts);

test('file tools cannot write User Layer files', () => {
  for (const f of ['cv.md', 'config/profile.yml', 'portals.yml', 'modes/_profile.md', 'data/applications.md', 'reports/001.md']) {
    assert.match(run('Edit', { file_path: `${root}/${f}` }) ?? '', /User Layer/, f);
  }
  assert.match(run('Write', { file_path: 'data/pipeline.md' }) ?? '', /User Layer/);
});

test('file tools can write System Layer files and the temp dir', () => {
  for (const f of ['scan-and-rank.mjs', 'modes/_shared.md', 'docs/a.md', 'config/scoring.example.yml']) {
    assert.equal(run('Edit', { file_path: `${root}/${f}` }), null, f);
  }
  assert.equal(run('Write', { file_path: '/tmp/scratch.txt' }), null);
});

test('file tools cannot write outside the repository', () => {
  assert.match(run('Write', { file_path: '/home/other/notes.md' }) ?? '', /outside the repository/);
});

test('shell writes to the User Layer are blocked, reads are allowed', () => {
  assert.match(run('Bash', { command: 'echo x >> data/applications.md' }) ?? '', /User Layer/);
  assert.match(run('PowerShell', { command: 'Set-Content cv.md "x"' }) ?? '', /User Layer/);
  assert.equal(run('Bash', { command: 'cat data/applications.md' }), null);
  assert.equal(run('Bash', { command: 'npm run verify' }), null);
});

test('winget mutations and send tools are blocked', () => {
  assert.match(run('Bash', { command: 'winget install foo' }) ?? '', /winget/);
  assert.equal(run('Bash', { command: 'git commit -m "docs: winget install is blocked"' }), null);
  assert.match(run('mcp__gmail__send_draft', {}) ?? '', /prohibited/);
  assert.match(run('Bash', { command: 'node gmail.mjs send_draft' }) ?? '', /send_draft/);
});
