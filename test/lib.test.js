import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitList } from '../src/lib/core.js';
import { matchesGlob } from '../src/lib/glob.js';
import { buildLineIndex, formatPatchWithLineNumbers, parsePatch } from '../src/lib/diff.js';
import { extractOutputText, neutralizeMentions, normalizeUsage, parseJsonLoose, strictSchema } from '../src/lib/grok.js';
import { parseOutputs } from './helpers.js';

test('splitList splits on newlines and top-level commas only', () => {
  assert.deepEqual(splitList('a, b\nc\n\n  d  '), ['a', 'b', 'c', 'd']);
  assert.deepEqual(splitList('**/*.{js,ts}, docs/**'), ['**/*.{js,ts}', 'docs/**']);
  assert.deepEqual(splitList(''), []);
});

test('glob matching', () => {
  assert.ok(matchesGlob('package-lock.json', '**/package-lock.json'));
  assert.ok(matchesGlob('apps/web/package-lock.json', '**/package-lock.json'));
  assert.ok(matchesGlob('docs/guide/a.md', '*.md'), 'basename patterns match at any depth');
  assert.ok(matchesGlob('src/a.ts', 'src/**/*.{js,ts}'));
  assert.ok(matchesGlob('src/deep/x/a.js', 'src/**/*.{js,ts}'));
  assert.ok(!matchesGlob('lib/a.js', 'src/**'));
  assert.ok(matchesGlob('dist/bundle.js', 'dist/'));
  assert.ok(matchesGlob('a/b/c.min.js', '**/*.min.js'));
  assert.ok(!matchesGlob('a/b/c.js', '**/*.min.js'));
  assert.ok(matchesGlob('file1.txt', 'file?.txt'));
  assert.ok(matchesGlob('x/file.c', '**/*.[ch]'));
  assert.ok(!matchesGlob('srcx/a.js', 'src/**'));
  assert.ok(matchesGlob('./src/a.js'.replace(/^\.\//, ''), './src/*.js'));
});

const PATCH = [
  '@@ -1,4 +1,5 @@',
  ' import x from "x";',
  '-const a = 1;',
  '+const a = 2;',
  '+const b = 3;',
  ' ',
  ' export default a;',
  '@@ -20,3 +21,3 @@ function foo() {',
  '   return 1;',
  '-  // old',
  '+  // new',
  ' }',
  '\\ No newline at end of file',
].join('\n');

test('parsePatch tracks old and new line numbers', () => {
  const hunks = parsePatch(PATCH);
  assert.equal(hunks.length, 2);
  const [h1, h2] = hunks;
  assert.deepEqual(
    h1.lines.map((l) => [l.type, l.newLine ?? null]),
    [
      ['ctx', 1],
      ['del', null],
      ['add', 2],
      ['add', 3],
      ['ctx', 4],
      ['ctx', 5],
    ],
  );
  assert.deepEqual(
    h2.lines.map((l) => [l.type, l.newLine ?? null]),
    [
      ['ctx', 21],
      ['del', null],
      ['add', 22],
      ['ctx', 23],
    ],
  );
});

test('parsePatch tolerates stripped whitespace on empty context lines', () => {
  const hunks = parsePatch('@@ -1,3 +1,3 @@\n a\n\n-b\n+c');
  assert.deepEqual(
    hunks[0].lines.map((l) => [l.type, l.newLine ?? l.oldLine]),
    [
      ['ctx', 1],
      ['ctx', 2],
      ['del', 3],
      ['add', 3],
    ],
  );
});

test('buildLineIndex lists commentable right-side lines with their hunk', () => {
  const index = buildLineIndex([{ filename: 'src/a.js', patch: PATCH }, { filename: 'img.png' }]);
  assert.ok(!index.has('img.png'));
  const lines = index.get('src/a.js').lines;
  assert.deepEqual([...lines.keys()], [1, 2, 3, 4, 5, 21, 22, 23]);
  assert.deepEqual(lines.get(2), { hunk: 0, added: true });
  assert.deepEqual(lines.get(23), { hunk: 1, added: false });
});

test('formatPatchWithLineNumbers shows new-file numbers', () => {
  const text = formatPatchWithLineNumbers(PATCH);
  assert.match(text, /^\s+2 \+ const a = 2;$/m);
  assert.match(text, /^\s+- const a = 1;$/m);
  assert.match(text, /^\s+21\s{3}\s*return 1;$/m);
});

test('extractOutputText reads Responses API output', () => {
  const data = {
    output: [
      { type: 'reasoning', summary: [] },
      { type: 'message', content: [{ type: 'output_text', text: '{"a":' }, { type: 'output_text', text: '1}' }] },
    ],
  };
  assert.equal(extractOutputText(data), '{"a":1}');
  assert.equal(extractOutputText({ output_text: 'hi' }), 'hi');
  assert.equal(extractOutputText({ choices: [{ message: { content: 'cc' } }] }), 'cc');
  assert.equal(extractOutputText({}), '');
});

test('parseJsonLoose handles fences and surrounding prose', () => {
  assert.deepEqual(parseJsonLoose('{"a":1}'), { a: 1 });
  assert.deepEqual(parseJsonLoose('```json\n{"a":2}\n```'), { a: 2 });
  assert.deepEqual(parseJsonLoose('Here you go: {"a":3} done'), { a: 3 });
  assert.throws(() => parseJsonLoose('nope'));
});

test('normalizeUsage supports both naming styles', () => {
  assert.deepEqual(normalizeUsage({ input_tokens: 10, output_tokens: 5 }), {
    inputTokens: 10,
    outputTokens: 5,
    reasoningTokens: 0,
    totalTokens: 15,
  });
  assert.equal(normalizeUsage({ prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 }).totalTokens, 7);
});

test('neutralizeMentions stops pings but keeps emails and code', () => {
  assert.equal(neutralizeMentions('ping @octocat now'), 'ping @​octocat now');
  assert.equal(neutralizeMentions('@team'), '@​team');
  assert.equal(neutralizeMentions('mail a@b.com'), 'mail a@b.com');
  assert.equal(neutralizeMentions('use `@Override`'), 'use `@Override`');
});

test('parseOutputs reads heredoc-style GITHUB_OUTPUT files', () => {
  const text = 'a<<D1\nhello\nD1\nb<<D2\nline1\nline2\nD2\n';
  assert.deepEqual(parseOutputs(text), { a: 'hello', b: 'line1\nline2' });
});

test('strictSchema closes every object without touching enums or the original', () => {
  const schema = {
    type: 'object',
    properties: {
      type: { type: 'string', enum: ['object'] },
      items: { type: 'array', items: { type: 'object', properties: { a: { type: 'integer' } }, required: ['a'] } },
      free: { type: 'object' },
    },
    required: ['type', 'items', 'free'],
  };
  const strict = strictSchema(schema);
  assert.equal(strict.additionalProperties, false);
  assert.equal(strict.properties.items.items.additionalProperties, false);
  assert.equal(strict.properties.free.additionalProperties, undefined, 'free-form objects stay open');
  assert.deepEqual(strict.properties.type.enum, ['object']);
  assert.equal(schema.additionalProperties, undefined, 'input is not mutated');
});
