// Parse unified-diff patches (as returned by the GitHub API) and index the lines
// a review comment may legally be attached to.

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/;

export function parsePatch(patch) {
  const hunks = [];
  let hunk = null;
  let oldLine = 0;
  let newLine = 0;
  let oldLeft = 0;
  let newLeft = 0;
  for (const raw of String(patch ?? '').split('\n')) {
    const header = HUNK_HEADER.exec(raw);
    if (header) {
      oldLine = Number(header[1]);
      newLine = Number(header[3]);
      oldLeft = header[2] === undefined ? 1 : Number(header[2]);
      newLeft = header[4] === undefined ? 1 : Number(header[4]);
      hunk = { header: raw, oldStart: oldLine, newStart: newLine, lines: [] };
      hunks.push(hunk);
      continue;
    }
    if (!hunk || (oldLeft <= 0 && newLeft <= 0)) continue;
    if (raw.startsWith('\\')) continue; // "\ No newline at end of file"
    const marker = raw[0];
    const content = raw.slice(1);
    if (marker === '+') {
      hunk.lines.push({ type: 'add', content, newLine });
      newLine++;
      newLeft--;
    } else if (marker === '-') {
      hunk.lines.push({ type: 'del', content, oldLine });
      oldLine++;
      oldLeft--;
    } else {
      // ' ' context line, or '' when trailing whitespace was stripped from it.
      hunk.lines.push({ type: 'ctx', content: marker === ' ' ? content : raw, oldLine, newLine });
      oldLine++;
      newLine++;
      oldLeft--;
      newLeft--;
    }
  }
  return hunks;
}

/**
 * Map of path -> { lines: Map<newLine, {hunk, added}> } for every right-side line
 * that appears in the pull request diff. Review comments can only target these.
 */
export function buildLineIndex(files) {
  const index = new Map();
  for (const file of files) {
    if (!file.patch) continue;
    const lines = new Map();
    parsePatch(file.patch).forEach((hunk, hunkIndex) => {
      for (const line of hunk.lines) {
        if (line.type === 'del') continue;
        lines.set(line.newLine, { hunk: hunkIndex, added: line.type === 'add' });
      }
    });
    index.set(file.filename, { lines });
  }
  return index;
}

/** Render a patch with right-side line numbers so the model can cite exact lines. */
export function formatPatchWithLineNumbers(patch) {
  const out = [];
  for (const hunk of parsePatch(patch)) {
    out.push(hunk.header);
    for (const line of hunk.lines) {
      if (line.type === 'del') out.push(`${''.padStart(6)} - ${line.content}`);
      else out.push(`${String(line.newLine).padStart(6)} ${line.type === 'add' ? '+' : ' '} ${line.content}`);
    }
  }
  return out.join('\n');
}
