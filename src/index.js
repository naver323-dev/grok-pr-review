import * as core from './lib/core.js';
import { GitHub, getContext, isTrustedAuthor } from './lib/github.js';
import { GrokClient } from './lib/grok.js';
import { buildLineIndex } from './lib/diff.js';
import {
  REVIEW_SCHEMA,
  SEVERITIES,
  buildInstructions,
  buildPrompt,
  extractReviewedSha,
  meetsThreshold,
  normalizeFindings,
  renderReviewBody,
  resolveTarget,
  selectFiles,
  toApiComment,
} from './review.js';

const ACTION_URL = 'https://github.com/naver323-dev/grok-pr-review';

function readOptions() {
  return {
    apiKey: core.getInput('xai-api-key'),
    githubToken: core.getInput('github-token', { required: true }),
    model: core.getInput('model') || 'grok-4.7',
    apiBaseUrl: core.getInput('api-base-url') || 'https://api.x.ai/v1',
    language: core.getInput('language') || 'English',
    instructions: core.getInput('instructions', { trim: false }),
    guidelinesFile: core.getInput('guidelines-file'),
    include: core.getListInput('include'),
    exclude: core.getListInput('exclude'),
    useDefaultExcludes: core.getBooleanInput('use-default-excludes', true),
    minSeverity: core.getChoiceInput('min-severity', SEVERITIES, 'minor'),
    maxComments: core.getIntInput('max-comments', 20, { min: 0, max: 100 }),
    maxDiffChars: core.getIntInput('max-diff-chars', 150_000, { min: 1_000, max: 2_000_000 }),
    maxOutputTokens: core.getIntInput('max-output-tokens', 16_000, { min: 256, max: 128_000 }),
    reasoningEffort: core.getInput('reasoning-effort'),
    suggestions: core.getBooleanInput('suggestions', true),
    incremental: core.getBooleanInput('incremental', true),
    reviewDrafts: core.getBooleanInput('review-drafts', false),
    skipLabel: core.getInput('skip-label'),
    triggerPhrase: core.getInput('trigger-phrase'),
    prNumber: core.getInput('pr-number'),
    failOn: core.getChoiceInput('fail-on-severity', ['none', ...SEVERITIES], 'none'),
    dryRun: core.getBooleanInput('dry-run', false),
  };
}

async function findLastReviewedSha(gh, owner, repo, number) {
  const reviews = await gh.paginate(`/repos/${owner}/${repo}/pulls/${number}/reviews`, { max: 1000 });
  let last = null;
  for (const review of reviews) {
    if (!isTrustedAuthor(review)) continue;
    const sha = extractReviewedSha(review.body);
    if (sha) last = sha;
  }
  return last;
}

function skip(reason) {
  core.info(`Skipping Grok review: ${reason}.`);
  core.setOutput('skipped', 'true');
}

async function run() {
  const opts = readOptions();
  const ctx = getContext();

  if (!opts.apiKey) {
    core.warning(
      'xai-api-key is empty, so the Grok review was skipped. Add an XAI_API_KEY repository secret. ' +
        'Note: secrets are not available to pull_request workflows triggered from forks.',
    );
    core.setOutput('skipped', 'true');
    return;
  }
  core.setSecret(opts.apiKey);

  const target = resolveTarget(ctx, opts);
  if (target.skip) return skip(target.skip);

  const { owner, repo } = ctx;
  const gh = new GitHub(opts.githubToken, { userAgent: 'grok-pr-review' });

  if (target.commentId) {
    await gh
      .request('POST', `/repos/${owner}/${repo}/issues/comments/${target.commentId}/reactions`, {
        body: { content: 'eyes' },
      })
      .catch((err) => core.debug(`Could not add reaction: ${err.message}`));
  }

  const pr = await gh.request('GET', `/repos/${owner}/${repo}/pulls/${target.number}`);
  if (pr.state !== 'open') return skip(`pull request #${pr.number} is ${pr.state}`);
  if (pr.draft && !opts.reviewDrafts && target.mode === 'event') return skip('the pull request is a draft');
  if (opts.skipLabel && (pr.labels || []).some((l) => l.name.toLowerCase() === opts.skipLabel.toLowerCase())) {
    return skip(`the pull request has the "${opts.skipLabel}" label`);
  }

  const headSha = pr.head.sha;
  const files = await gh.paginate(`/repos/${owner}/${repo}/pulls/${pr.number}/files`, { max: 3000 });
  core.info(`Pull request #${pr.number} changes ${files.length} file(s); head ${headSha.slice(0, 7)}.`);

  // Incremental mode: only review commits pushed since the last Grok review.
  let scope = { type: 'full', base: pr.base.sha, head: headSha };
  let candidates = files;
  if (opts.incremental && target.mode === 'event') {
    const lastSha = await findLastReviewedSha(gh, owner, repo, pr.number);
    if (lastSha === headSha) return skip(`commit ${headSha.slice(0, 7)} was already reviewed`);
    if (lastSha) {
      try {
        const cmp = await gh.request('GET', `/repos/${owner}/${repo}/compare/${lastSha}...${headSha}`);
        if (cmp.status === 'ahead') {
          const prPaths = new Set(files.map((f) => f.filename));
          candidates = (cmp.files || []).filter((f) => prPaths.has(f.filename));
          scope = { type: 'incremental', base: lastSha, head: headSha };
          core.info(`Incremental review of ${lastSha.slice(0, 7)}..${headSha.slice(0, 7)} (${candidates.length} file(s)).`);
        } else {
          core.info(`History changed since the last review (${cmp.status}); reviewing the full pull request.`);
        }
      } catch (err) {
        if (err.status !== 404) throw err;
        core.info('The previously reviewed commit no longer exists; reviewing the full pull request.');
      }
    }
  }

  const { reviewable, skipped } = selectFiles(candidates, opts);
  if (reviewable.length === 0) return skip('no reviewable file changes');

  let guidelines = '';
  if (opts.guidelinesFile) {
    // Read from the base branch so a pull request cannot rewrite its own review rules.
    guidelines = (await gh.getFileContent(owner, repo, opts.guidelinesFile, pr.base.sha)) || '';
    if (guidelines) core.info(`Using review guidelines from ${opts.guidelinesFile}.`);
  }

  const { prompt, overBudget } = buildPrompt({
    repo: `${owner}/${repo}`,
    pr,
    scope,
    files: reviewable,
    skipped,
    maxChars: opts.maxDiffChars,
  });
  const instructions = buildInstructions({
    language: opts.language,
    guidelines,
    extraInstructions: opts.instructions,
    maintainerRequest: target.request,
  });

  core.info(`Asking ${opts.model} to review ${reviewable.length - overBudget.length} file(s)...`);
  const grok = new GrokClient({
    apiKey: opts.apiKey,
    model: opts.model,
    baseUrl: opts.apiBaseUrl,
    userAgent: 'grok-pr-review',
  });
  const response = await grok.json({
    instructions,
    input: prompt,
    schema: REVIEW_SCHEMA,
    schemaName: 'pull_request_review',
    maxOutputTokens: opts.maxOutputTokens,
    reasoningEffort: opts.reasoningEffort || undefined,
  });
  const result = response.data;

  const lineIndex = buildLineIndex(files);
  const { placed, unplaced } = normalizeFindings(result.comments, lineIndex, opts);
  const allSkipped = [...skipped, ...overBudget];
  const renderArgs = {
    result,
    placed,
    unplaced,
    skipped: allSkipped,
    scope,
    model: response.model,
    usage: response.usage,
    headSha,
    actionUrl: ACTION_URL,
  };
  let body = renderReviewBody(renderArgs);
  const apiComments = placed.map((f) => toApiComment(f, { suggestions: opts.suggestions }));

  core.info(
    `Grok found ${placed.length + unplaced.length} issue(s): ${placed.length} inline, ${unplaced.length} in the summary. ` +
      `Tokens: ${response.usage.inputTokens} in / ${response.usage.outputTokens} out.`,
  );

  let review = null;
  if (opts.dryRun) {
    core.startGroup('Dry run: review that would be posted');
    core.info(body);
    for (const c of apiComments) core.info(`\n--- ${c.path}:${c.start_line ? `${c.start_line}-` : ''}${c.line}\n${c.body}`);
    core.endGroup();
  } else {
    const endpoint = `/repos/${owner}/${repo}/pulls/${pr.number}/reviews`;
    try {
      review = await gh.request('POST', endpoint, {
        body: { commit_id: headSha, event: 'COMMENT', body, comments: apiComments },
      });
    } catch (err) {
      if (err.status !== 422 || apiComments.length === 0) throw err;
      core.warning(`GitHub rejected the inline comments (${err.message}); posting them in the review body instead.`);
      body = renderReviewBody({ ...renderArgs, inlineFallback: true });
      review = await gh.request('POST', endpoint, { body: { commit_id: headSha, event: 'COMMENT', body } });
    }
    core.info(`Posted review: ${review.html_url}`);
  }

  core.appendSummary(body);
  const findings = [...placed, ...unplaced];
  core.setOutput('skipped', 'false');
  core.setOutput('verdict', result.verdict);
  core.setOutput('comments', String(placed.length));
  core.setOutput('findings', JSON.stringify(findings));
  core.setOutput('reviewed-sha', headSha);
  core.setOutput('review-id', review ? String(review.id) : '');
  core.setOutput('review-url', review?.html_url ?? '');

  const blocking = meetsThreshold(findings, opts.failOn);
  if (blocking.length) {
    core.setFailed(`Grok found ${blocking.length} issue(s) at or above "${opts.failOn}" severity.`);
  }
}

run().catch((err) => core.setFailed(err?.message || String(err)));
