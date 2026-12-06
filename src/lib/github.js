// Tiny GitHub REST client built on fetch (Node 20+), with pagination and retries.
import { existsSync, readFileSync } from 'node:fs';

const RETRYABLE = new Set([500, 502, 503, 504]);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class GitHubError extends Error {
  constructor(status, message, method, path) {
    super(`GitHub API ${method} ${path} failed (${status}): ${message}`);
    this.name = 'GitHubError';
    this.status = status;
  }
}

export class GitHub {
  constructor(token, { baseUrl, userAgent = 'grok-github-action', maxRetries = 3 } = {}) {
    if (!token) throw new Error('A GitHub token is required');
    this.token = token;
    this.baseUrl = (baseUrl || process.env.GITHUB_API_URL || 'https://api.github.com').replace(/\/+$/, '');
    this.userAgent = userAgent;
    this.maxRetries = maxRetries;
  }

  url(path, query) {
    const url = new URL(/^https?:\/\//.test(path) ? path : `${this.baseUrl}${path}`);
    for (const [key, value] of Object.entries(query || {})) {
      if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
    }
    return url;
  }

  async request(method, path, { body, query, accept, withHeaders = false } = {}) {
    const url = this.url(path, query);
    const headers = {
      Authorization: `Bearer ${this.token}`,
      Accept: accept || 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': this.userAgent,
    };
    if (body !== undefined) headers['Content-Type'] = 'application/json';

    for (let attempt = 0; ; attempt++) {
      let res;
      try {
        res = await fetch(url, {
          method,
          headers,
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: AbortSignal.timeout(60_000),
        });
      } catch (err) {
        if (attempt < this.maxRetries) {
          await sleep(1000 * 2 ** attempt);
          continue;
        }
        throw new GitHubError('network', err.message, method, url.pathname);
      }

      const retryAfter = Number(res.headers.get('retry-after'));
      const rateLimited =
        (res.status === 403 || res.status === 429) &&
        (retryAfter > 0 || res.headers.get('x-ratelimit-remaining') === '0');
      if ((RETRYABLE.has(res.status) || rateLimited) && attempt < this.maxRetries) {
        const wait = retryAfter > 0 ? Math.min(retryAfter, 60) * 1000 : 1000 * 2 ** attempt;
        await sleep(wait);
        continue;
      }

      const text = await res.text();
      let data = null;
      if (text) {
        try {
          data = JSON.parse(text);
        } catch {
          data = text;
        }
      }
      if (!res.ok) {
        const message = (data && typeof data === 'object' && data.message) || String(text).slice(0, 300);
        const details =
          data && typeof data === 'object' && Array.isArray(data.errors) && data.errors.length
            ? ` (${JSON.stringify(data.errors).slice(0, 300)})`
            : '';
        throw new GitHubError(res.status, `${message}${details}`, method, url.pathname);
      }
      return withHeaders ? { data, headers: res.headers } : data;
    }
  }

  /** Follow `Link: rel="next"` headers until `max` items are collected. */
  async paginate(path, { query, max = 1000, extract } = {}) {
    const results = [];
    let next = this.url(path, { per_page: 100, ...query }).toString();
    while (next && results.length < max) {
      const { data, headers } = await this.request('GET', next, { withHeaders: true });
      const items = extract ? extract(data) : data;
      if (!Array.isArray(items) || items.length === 0) break;
      results.push(...items);
      const match = /<([^>]+)>;\s*rel="next"/.exec(headers.get('link') || '');
      next = match ? match[1] : null;
    }
    return results.slice(0, max);
  }

  /** Read a file from the repository, or return null when it does not exist. */
  async getFileContent(owner, repo, path, ref) {
    try {
      const data = await this.request('GET', `/repos/${owner}/${repo}/contents/${encodePath(path)}`, {
        query: ref ? { ref } : undefined,
        accept: 'application/vnd.github.raw+json',
      });
      if (typeof data === 'string') return data;
      if (data && typeof data === 'object' && typeof data.content === 'string') {
        return Buffer.from(data.content, data.encoding || 'base64').toString('utf8');
      }
      return null;
    } catch (err) {
      if (err.status === 404) return null;
      throw err;
    }
  }
}

function encodePath(path) {
  return path
    .replace(/^\/+/, '')
    .split('/')
    .map((part) => encodeURIComponent(part))
    .join('/');
}

export function getContext() {
  const eventPath = process.env.GITHUB_EVENT_PATH;
  let payload = {};
  if (eventPath && existsSync(eventPath)) {
    payload = JSON.parse(readFileSync(eventPath, 'utf8'));
  }
  const [owner = '', repo = ''] = (process.env.GITHUB_REPOSITORY || '').split('/');
  const serverUrl = (process.env.GITHUB_SERVER_URL || 'https://github.com').replace(/\/+$/, '');
  const runId = process.env.GITHUB_RUN_ID;
  return {
    eventName: process.env.GITHUB_EVENT_NAME || '',
    payload,
    owner,
    repo,
    ref: process.env.GITHUB_REF || '',
    sha: process.env.GITHUB_SHA || '',
    serverUrl,
    runUrl: runId ? `${serverUrl}/${owner}/${repo}/actions/runs/${runId}` : '',
  };
}

const TRUSTED_ASSOCIATIONS = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);

/** True for content written by a bot (e.g. github-actions[bot]) or by a repo maintainer. */
export function isTrustedAuthor(item) {
  return item?.user?.type === 'Bot' || TRUSTED_ASSOCIATIONS.has(item?.author_association);
}

export function isMaintainer(association) {
  return TRUSTED_ASSOCIATIONS.has(association);
}
