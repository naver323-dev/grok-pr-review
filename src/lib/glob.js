// Small glob matcher: supports **, *, ?, {a,b} and [abc].
// Patterns without a "/" match at any depth (like .gitignore), so "*.md" matches "docs/a.md".
// A trailing "/" matches everything under that directory.

const cache = new Map();

export function globToRegExp(pattern) {
  if (cache.has(pattern)) return cache.get(pattern);
  let p = pattern.trim().replace(/^\.\//, '');
  if (p.endsWith('/')) p += '**';
  if (!p.includes('/')) p = `**/${p}`;
  else if (p.startsWith('/')) p = p.slice(1);

  let re = '';
  let braceDepth = 0;
  for (let i = 0; i < p.length; i++) {
    const ch = p[i];
    if (ch === '*') {
      if (p[i + 1] === '*') {
        if (p[i + 2] === '/') {
          re += '(?:.*/)?';
          i += 2;
        } else {
          re += '.*';
          i += 1;
        }
      } else {
        re += '[^/]*';
      }
    } else if (ch === '?') {
      re += '[^/]';
    } else if (ch === '{') {
      braceDepth++;
      re += '(?:';
    } else if (ch === '}' && braceDepth > 0) {
      braceDepth--;
      re += ')';
    } else if (ch === ',' && braceDepth > 0) {
      re += '|';
    } else if (ch === '[') {
      const close = p.indexOf(']', i + 1);
      if (close === -1) {
        re += '\\[';
      } else {
        let cls = p.slice(i + 1, close);
        if (cls.startsWith('!')) cls = `^${cls.slice(1)}`;
        re += `[${cls.replace(/\\/g, '\\\\')}]`;
        i = close;
      }
    } else {
      re += ch.replace(/[.+^$()|\\\]]/g, '\\$&');
    }
  }
  const regex = new RegExp(`^${re}$`);
  cache.set(pattern, regex);
  return regex;
}

export function matchesGlob(path, pattern) {
  return globToRegExp(pattern).test(path);
}

export function matchesAny(path, patterns) {
  return patterns.some((pattern) => matchesGlob(path, pattern));
}
