# Review guidelines for grok-pr-review

- This action must stay dependency-free: flag any new npm dependency or `require`/`import` of a package that is not a Node.js built-in.
- Code runs on the `node24` Actions runtime; flag APIs that are not available in Node 20+.
- Never log secrets. Flag any log line that could print the API key or GitHub token.
- Pure logic belongs in `src/review.js` or `src/lib/*` with unit tests; `src/index.js` should only wire inputs, API calls and outputs.
- New inputs must be added to `action.yml`, read in `readOptions()`, and documented in the README.
