/**
 * Edit the ego-browser entry in a DSH profile's cordis.patch.yml.
 *
 * Only the `chromePath` key is touched; every other key of the entry (for
 * example `headless: true`) and every other entry stay as they are.
 *
 * DSH's YAML writer may fold a long plain scalar over several lines:
 *
 *     chromePath: /Users/me/Library/Application
 *       Support/dsh-desktop/harness/vendor/...
 *
 * Replacing or removing the key therefore has to consume the continuation
 * lines too (anything indented deeper than the `chromePath:` key itself),
 * otherwise the leftover continuation would corrupt the next parse.
 */

/** Set/replace chromePath inside an existing ego-browser entry, or append one. */
export function setChromePath(text, binary) {
  const block = findBlock(text);
  if (!block) {
    const sep = text.endsWith('\n') || text === '' ? '' : '\n';
    const line = `    chromePath: ${quote(binary)}`;
    return `${text}${sep}- id: ego-browser\n  name: dsh-ego-browser\n  config:\n${line}\n`;
  }
  const { start, end, body } = block;
  const lines = body.split('\n');
  const existing = lines.findIndex((l) => /^\s+chromePath:/u.test(l));
  if (existing !== -1) {
    const indent = lines[existing].match(/^ */u)[0];
    const stop = chromePathEnd(lines, existing);
    lines.splice(existing, stop - existing, `${indent}chromePath: ${quote(binary)}`);
  } else {
    const configAt = lines.findIndex((l) => /^  config:\s*$/u.test(l));
    if (configAt !== -1) lines.splice(configAt + 1, 0, `    chromePath: ${quote(binary)}`);
    else lines.push('  config:', `    chromePath: ${quote(binary)}`);
  }
  return text.slice(0, start) + lines.join('\n') + text.slice(end);
}

/** Drop chromePath from the ego-browser entry, keeping the entry itself. */
export function removeChromePath(text) {
  const block = findBlock(text);
  if (!block) return text;
  const lines = block.body.split('\n');
  const existing = lines.findIndex((l) => /^\s+chromePath:/u.test(l));
  if (existing !== -1) {
    const stop = chromePathEnd(lines, existing);
    lines.splice(existing, stop - existing);
  }
  return text.slice(0, block.start) + lines.join('\n') + text.slice(block.end);
}

/** Locate the top-level `- id: ego-browser` entry. */
export function findBlock(text) {
  const lines = text.split('\n');
  const startIdx = lines.findIndex((l) => /^- id:\s*['"]?ego-browser['"]?\s*$/u.test(l));
  if (startIdx === -1) return null;
  let endIdx = lines.length;
  for (let i = startIdx + 1; i < lines.length; i += 1) {
    if (/^- /u.test(lines[i])) { endIdx = i; break; }
  }
  const body = lines.slice(startIdx, endIdx).join('\n');
  const start = lines.slice(0, startIdx).join('\n').length + (startIdx > 0 ? 1 : 0);
  const end = start + body.length;
  return { start, end, body };
}

/**
 * Index just past the chromePath value: the key line plus any continuation
 * lines indented deeper than the key (a folded scalar).
 */
function chromePathEnd(lines, index) {
  const indent = lines[index].match(/^ */u)[0].length;
  let end = index + 1;
  while (end < lines.length) {
    const line = lines[end];
    if (line.trim() === '') break;
    const cur = line.match(/^ */u)[0].length;
    if (cur <= indent) break;
    end += 1;
  }
  return end;
}

function quote(s) {
  if (/^[A-Za-z0-9_./-]+$/u.test(s)) return s;
  // YAML double-quoted strings treat backslash as an escape, so Windows paths
  // (C:\Users\...) must escape it or YAML would try to interpret \U.
  return `"${s.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
}
