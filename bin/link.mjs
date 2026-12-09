#!/usr/bin/env node
/**
 * Point dsh-ego-browser at the managed chrome-headless-shell.
 *
 * Idempotently edits the active profile's `cordis.patch.yml`:
 *   - id: ego-browser
 *     name: dsh-ego-browser
 *     config:
 *       chromePath: <managed shell binary>
 *
 * Keeps every other key of that entry (e.g. `headless: true`) untouched.
 * A timestamped backup is written next to the patch before editing.
 *
 * Usage: node bin/link.mjs [--undo] [--home DIR] [--profile-dir DIR]
 */
import { readFile, writeFile, copyFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { shellBinary, dshHome } from '../lib/chromium.mjs';

const argv = process.argv.slice(2);
const undo = argv.includes('--undo');
const value = (name) => {
  const i = argv.indexOf(name);
  return i === -1 ? undefined : argv[i + 1];
};

const home = value('--home') || dshHome();
const profileDir = value('--profile-dir')
  || process.env.DSH_PROFILE_DIR
  || join(home, 'profiles', 'desktop');
const patchFile = join(profileDir, 'cordis.patch.yml');

if (!existsSync(patchFile)) {
  console.error(`no profile patch at ${patchFile} — is the desktop profile installed?`);
  process.exit(1);
}

const binary = shellBinary(home);
if (!undo && !existsSync(binary)) {
  console.error(`headless shell missing at ${binary}\nrun: node bin/sync.mjs`);
  process.exit(1);
}

const text = await readFile(patchFile, 'utf8');
const next = undo ? removeChromePath(text) : setChromePath(text, binary);

if (next === text) {
  console.log(`already ${undo ? 'unlinked' : 'linked'}: ${patchFile}`);
  process.exit(0);
}

const backup = `${patchFile}.bak.${timestamp()}`;
await copyFile(patchFile, backup);
await writeFile(patchFile, next);
console.log(`${undo ? 'unlinked' : 'linked'} chromePath in ${patchFile}`);
console.log(`backup: ${backup}`);
console.log('restart DSH Desktop for the change to take effect, then check: ego_doctor');
console.log('(or kill the agent browser: pkill -f "ego-lite-linux/profile")');

/** Set/replace chromePath inside an existing ego-browser entry, or append one. */
export function setChromePath(text, binary) {
  const block = findBlock(text);
  const line = `    chromePath: ${quote(binary)}`;
  if (!block) {
    const sep = text.endsWith('\n') ? '' : '\n';
    return `${text}${sep}- id: ego-browser\n  name: dsh-ego-browser\n  config:\n${line}\n`;
  }
  const { start, end, body } = block;
  const lines = body.split('\n');
  const existing = lines.findIndex((l) => /^\s+chromePath:/u.test(l));
  if (existing !== -1) {
    lines[existing] = line;
  } else {
    const configAt = lines.findIndex((l) => /^  config:\s*$/u.test(l));
    if (configAt !== -1) lines.splice(configAt + 1, 0, line);
    else lines.push('  config:', line);
  }
  return text.slice(0, start) + lines.join('\n') + text.slice(end);
}

/** Drop chromePath from the ego-browser entry, keeping the entry itself. */
export function removeChromePath(text) {
  const block = findBlock(text);
  if (!block) return text;
  const lines = block.body.split('\n').filter((l) => !/^\s+chromePath:/u.test(l));
  return text.slice(0, block.start) + lines.join('\n') + text.slice(block.end);
}

function findBlock(text) {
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

function quote(s) {
  return /^[A-Za-z0-9_./-]+$/u.test(s) ? s : `"${s.replaceAll('"', '\\"')}"`;
}

function timestamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}
