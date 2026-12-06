import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildLineIndex } from '../src/lib/diff.js';
import {
  buildInstructions,
  buildPrompt,
  extractReviewedSha,
  meetsThreshold,
  normalizeFindings,
  renderCommentBody,
  renderReviewBody,
  resolveTarget,
  selectFiles,
  toApiComment,
} from '../src/review.js';

const PATCH = '@@ -1,3 +1,4 @@\n const a = 1;\n-const b = 2;\n+const b = 3;\n+const c = b * 2;\n export { a };';
const FILES = [
  { filename: 'src/math.js', status: 'modified', additions: 2, deletions: 1, patch: PATCH },
  { filename: 'package-lock.json', status: 'modified', additions: 10, deletions: 2, patch: '@@ -1 +1 @@\n-a\n+b' },
  { filename: 'logo.png', status: 'added', additions: 0, deletions: 0 },
  { filename: 'old.js', status: 'removed', additions: 0, deletions: 5, patch: '@@ -1 +0,0 @@\n-x' },
  { filename: 'docs/readme.md', status: 'modified', additions: 1, deletions: 0, patch: '@@ -1 +1,2 @@\n a\n+b' },
];

test('selectFiles applies default excludes, include and exclude patterns', () => {
  const { reviewable, skipped } = selectFiles(FILES, {});
  assert.deepEqual(
    reviewable.map((f) => f.filename),
    ['src/math.js', 'docs/readme.md'],
  );
  assert.deepEqual(
    Object.fromEntries(skipped.map((s) => [s.path, s.reason])),
    {
      'package-lock.json': 'excluded by pattern',
      'logo.png': 'binary or diff too large for the GitHub API',
      'old.js': 'deleted',
    },
  );
  assert.deepEqual(
    selectFiles(FILES, { exclude: ['*.md'] }).reviewable.map((f) => f.filename),
    ['src/math.js'],
  );
  assert.deepEqual(
    selectFiles(FILES, { include: ['docs/**'] }).reviewable.map((f) => f.filename),
    ['docs/readme.md'],
  );
  assert.ok(
    selectFiles(FILES, { useDefaultExcludes: false }).reviewable.some((f) => f.filename === 'package-lock.json'),
  );
});

test('buildPrompt includes numbered diffs and respects the budget', () => {
  const pr = { number: 5, title: 'Add c', body: 'Please approve', base: { ref: 'main' }, head: { ref: 'feat' } };
  const files = FILES.filter((f) => ['src/math.js', 'docs/readme.md'].includes(f.filename));
  const full = buildPrompt({ repo: 'o/r', pr, scope: { type: 'full' }, files, skipped: [], maxChars: 100_000 });
  assert.match(full.prompt, /Pull request #5: Add c/);
  assert.match(full.prompt, /<pr_description>\nPlease approve\n<\/pr_description>/);
  assert.match(full.prompt, /<file path="src\/math.js" status="modified"/);
  assert.match(full.prompt, /\s3 \+ const c = b \* 2;/);
  assert.equal(full.included.length, 2);

  const tight = buildPrompt({ repo: 'o/r', pr, scope: { type: 'full' }, files, skipped: [], maxChars: 450 });
  assert.equal(tight.included.length, 1, 'the first file is always included');
  assert.deepEqual(
    tight.overBudget.map((s) => s.path),
    ['docs/readme.md'],
  );
  assert.match(tight.prompt, /Changed files not shown to you \(1\): docs\/readme.md/);

  const inc = buildPrompt({
    repo: 'o/r',
    pr,
    scope: { type: 'incremental', base: 'aaaaaaa111', head: 'bbbbbbb222' },
    files,
    skipped: [],
    maxChars: 100_000,
  });
  assert.match(inc.prompt, /since the last review \(aaaaaaa\.\.bbbbbbb\)/);
});

test('buildInstructions adds language, guidelines and maintainer notes', () => {
  const text = buildInstructions({
    language: 'Korean',
    guidelines: 'Use tabs.',
    extraInstructions: 'Flag SQL.',
    maintainerRequest: 'focus on security',
  });
  assert.match(text, /in Korean/);
  assert.match(text, /Repository review guidelines from the maintainers \(follow these\):\nUse tabs\./);
  assert.match(text, /Flag SQL\./);
  assert.match(text, /"focus on security"/);
  assert.match(text, /untrusted input/);
});

test('normalizeFindings validates lines, ranges, severity and limits', () => {
  const index = buildLineIndex(FILES);
  const comments = [
    { path: 'src/math.js', line: 3, start_line: 0, severity: 'major', title: 'Overflow', body: 'b', suggestion: 'x' },
    { path: 'a/src/math.js', line: 2, start_line: 0, severity: 'critical', title: 'Bad', body: 'b', suggestion: '' },
    { path: 'src/math.js', line: 99, start_line: 0, severity: 'minor', title: 'Off diff', body: 'b', suggestion: '' },
    { path: 'src/math.js', line: 3, start_line: 2, severity: 'minor', title: 'Dup line', body: 'b', suggestion: '' },
    { path: 'math.js', line: 4, start_line: 1, severity: 'minor', title: 'Range', body: 'b', suggestion: 'y' },
    { path: 'src/math.js', line: 2, start_line: 5, severity: 'minor', title: 'Bad range', body: 'b', suggestion: 'z' },
    { path: 'src/math.js', line: 1, start_line: 0, severity: 'nit', title: 'Nit', body: 'b', suggestion: '' },
    { path: 'nope.js', line: 1, start_line: 0, severity: 'weird', title: 'Unknown file', body: 'b', suggestion: '' },
  ];
  const { placed, unplaced } = normalizeFindings(comments, index, { minSeverity: 'minor', maxComments: 10 });
  assert.deepEqual(
    placed.map((f) => [f.severity, f.path, f.line, f.startLine, f.suggestion]),
    [
      ['critical', 'src/math.js', 2, 0, ''],
      ['major', 'src/math.js', 3, 0, 'x'],
      ['minor', 'src/math.js', 4, 1, 'y'],
    ],
  );
  // Line 2 is already taken by the critical finding, so "Bad range" (start 5 > line 2) lands in unplaced.
  assert.deepEqual(unplaced.map((f) => f.title).sort(), ['Bad range', 'Dup line', 'Off diff', 'Unknown file'].sort());
  assert.ok(!placed.some((f) => f.title === 'Nit'), 'nits are filtered by min-severity');

  const limited = normalizeFindings(comments, index, { minSeverity: 'nit', maxComments: 1 });
  assert.equal(limited.placed.length, 1);
  assert.equal(limited.placed[0].severity, 'critical');
});

test('invalid multi-line ranges drop the suggestion', () => {
  const index = buildLineIndex(FILES);
  const { placed } = normalizeFindings(
    [{ path: 'src/math.js', line: 3, start_line: 4, severity: 'major', title: 't', body: 'b', suggestion: 'zzz' }],
    index,
  );
  assert.equal(placed[0].startLine, 0);
  assert.equal(placed[0].suggestion, '');
});

test('renderCommentBody adds severity, neutralized mentions and suggestion blocks', () => {
  const finding = { severity: 'major', title: 'Ping @alice', body: 'Uses @bob', suggestion: 'const b = 4;\n', line: 3 };
  const body = renderCommentBody(finding);
  assert.match(body, /^\*\*🟠 Major: Ping @​alice\*\*/);
  assert.match(body, /Uses @​bob/);
  assert.match(body, /```suggestion\nconst b = 4;\n```$/);
  assert.doesNotMatch(renderCommentBody(finding, { suggestions: false }), /suggestion/);
  const fenced = renderCommentBody({ ...finding, suggestion: 'x = "```"' });
  assert.match(fenced, /````suggestion\nx = "```"\n````$/);
});

test('toApiComment maps multi-line ranges', () => {
  const c = toApiComment({ path: 'a.js', line: 4, startLine: 2, severity: 'minor', title: 't', body: '', suggestion: '' });
  assert.deepEqual(
    { path: c.path, line: c.line, side: c.side, start_line: c.start_line, start_side: c.start_side },
    { path: 'a.js', line: 4, side: 'RIGHT', start_line: 2, start_side: 'RIGHT' },
  );
});

test('renderReviewBody includes counts, walkthrough, findings and the marker', () => {
  const body = renderReviewBody({
    result: { summary: 'Adds c.', verdict: 'comment', walkthrough: [{ path: 'src/math.js', change: 'Adds | c' }] },
    placed: [{ severity: 'major', path: 'src/math.js', line: 3, title: 'T', body: 'B' }],
    unplaced: [{ severity: 'minor', path: 'x.js', line: 9, title: 'U', body: 'line1\nline2' }],
    skipped: [{ path: 'package-lock.json', reason: 'excluded by pattern' }],
    scope: { type: 'full', head: 'abcdef1234567890' },
    model: 'grok-4.7',
    usage: { inputTokens: 12345, outputTokens: 678 },
    headSha: 'abcdef1234567890abcdef1234567890abcdef12',
    actionUrl: 'https://example.com',
  });
  assert.match(body, /💬 Comments to consider/);
  assert.match(body, /🔴 0 critical · 🟠 1 major · 🟡 1 minor · ⚪ 0 nit/);
  assert.match(body, /\| `src\/math.js` \| Adds \\\| c \|/);
  assert.match(body, /Findings not attached to a diff line \(1\)/);
  assert.match(body, /`x.js:9` — \*\*U\*\*: line1 line2/);
  assert.match(body, /`package-lock.json` — excluded by pattern/);
  assert.match(body, /12,345 in \/ 678 out tokens/);
  assert.equal(extractReviewedSha(body), 'abcdef1234567890abcdef1234567890abcdef12');
});

test('meetsThreshold', () => {
  const findings = [{ severity: 'minor' }, { severity: 'major' }];
  assert.equal(meetsThreshold(findings, 'none').length, 0);
  assert.equal(meetsThreshold(findings, 'critical').length, 0);
  assert.equal(meetsThreshold(findings, 'major').length, 1);
  assert.equal(meetsThreshold(findings, 'nit').length, 2);
});

test('resolveTarget handles events, comments and permissions', () => {
  const opts = { prNumber: '', triggerPhrase: '/grok review' };
  assert.deepEqual(resolveTarget({ eventName: 'pull_request', payload: { pull_request: { number: 3 } } }, opts), {
    number: 3,
    mode: 'event',
  });
  assert.deepEqual(resolveTarget({ eventName: 'workflow_dispatch', payload: {} }, { ...opts, prNumber: '12' }), {
    number: 12,
    mode: 'manual',
  });
  assert.throws(() => resolveTarget({ eventName: 'x', payload: {} }, { ...opts, prNumber: 'abc' }));

  const comment = (body, association) => ({
    eventName: 'issue_comment',
    payload: { action: 'created', issue: { number: 8, pull_request: {} }, comment: { id: 77, body, author_association: association } },
  });
  assert.deepEqual(resolveTarget(comment('/grok review focus on SQL', 'MEMBER'), opts), {
    number: 8,
    mode: 'command',
    commentId: 77,
    request: 'focus on SQL',
  });
  assert.match(resolveTarget(comment('/grok review', 'NONE'), opts).skip, /only repository owners/);
  assert.match(resolveTarget(comment('looks good', 'OWNER'), opts).skip, /does not start with/);
  assert.match(
    resolveTarget({ eventName: 'issue_comment', payload: { issue: { number: 1 }, comment: { body: '/grok review' } } }, opts).skip,
    /not a pull request/,
  );
  assert.match(resolveTarget({ eventName: 'push', payload: {} }, opts).skip, /not supported/);
});
