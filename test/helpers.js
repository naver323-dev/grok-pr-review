// Test helpers: a mock HTTP server standing in for both the GitHub and xAI APIs,
// and a runner that executes the action entry point like the Actions runner does.
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export async function startMockServer(routes) {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const url = new URL(req.url, 'http://localhost');
    let body;
    try {
      body = raw ? JSON.parse(raw) : undefined;
    } catch {
      body = raw;
    }
    const entry = {
      method: req.method,
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      headers: req.headers,
      body,
    };
    requests.push(entry);
    const route = routes.find(
      (r) => r.method === req.method && (typeof r.path === 'string' ? r.path === url.pathname : r.path.test(url.pathname)),
    );
    if (!route) {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ message: `No mock for ${req.method} ${url.pathname}` }));
      return;
    }
    const result = (await route.handler(entry, requests)) ?? {};
    res.writeHead(result.status ?? 200, { 'content-type': 'application/json', ...(result.headers || {}) });
    if (result.body === undefined) res.end();
    else res.end(typeof result.body === 'string' ? result.body : JSON.stringify(result.body));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    find: (method, path) => requests.filter((r) => r.method === method && (typeof path === 'string' ? r.path === path : path.test(r.path))),
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

/** Run the action entry point in a child process (async, so the mock server keeps serving). */
export async function runAction(entry, { inputs = {}, env = {}, event = {}, eventName = 'pull_request' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'grok-action-test-'));
  const eventPath = join(dir, 'event.json');
  const outputPath = join(dir, 'output.txt');
  const summaryPath = join(dir, 'summary.md');
  writeFileSync(eventPath, JSON.stringify(event));
  writeFileSync(outputPath, '');
  writeFileSync(summaryPath, '');

  const inputEnv = {};
  for (const [name, value] of Object.entries(inputs)) {
    inputEnv[`INPUT_${name.replace(/ /g, '_').toUpperCase()}`] = String(value);
  }

  const child = spawn(process.execPath, [entry], {
    env: {
      PATH: process.env.PATH,
      GITHUB_EVENT_PATH: eventPath,
      GITHUB_EVENT_NAME: eventName,
      GITHUB_OUTPUT: outputPath,
      GITHUB_STEP_SUMMARY: summaryPath,
      GITHUB_REPOSITORY: 'octo/demo',
      GITHUB_SERVER_URL: 'https://github.com',
      RUNNER_TEMP: dir,
      ...env,
      ...inputEnv,
    },
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (d) => (stdout += d));
  child.stderr.on('data', (d) => (stderr += d));
  const code = await new Promise((resolve) => child.on('close', resolve));
  return {
    code,
    stdout,
    stderr,
    outputs: parseOutputs(readFileSync(outputPath, 'utf8')),
    summary: readFileSync(summaryPath, 'utf8'),
    dir,
  };
}

export function parseOutputs(text) {
  const outputs = {};
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const match = /^([^<]+)<<(.+)$/.exec(lines[i]);
    if (!match) continue;
    const [, name, delimiter] = match;
    const value = [];
    i++;
    while (i < lines.length && lines[i] !== delimiter) value.push(lines[i++]);
    outputs[name] = value.join('\n');
  }
  return outputs;
}

/** Shape of a successful xAI Responses API reply carrying `data` as JSON text. */
export function grokResponse(data, usage = { input_tokens: 1200, output_tokens: 300, total_tokens: 1500 }) {
  return {
    id: 'resp_test',
    object: 'response',
    status: 'completed',
    model: 'grok-test',
    output: [
      { type: 'reasoning', summary: [{ type: 'summary_text', text: 'thinking...' }] },
      {
        type: 'message',
        role: 'assistant',
        content: [{ type: 'output_text', text: JSON.stringify(data) }],
      },
    ],
    usage,
  };
}
