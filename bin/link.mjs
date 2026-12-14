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
import { setChromePath, removeChromePath } from '../lib/patch.mjs';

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

const backup = await uniqueBackupPath(patchFile);
await copyFile(patchFile, backup);
await writeFile(patchFile, next);
console.log(`${undo ? 'unlinked' : 'linked'} chromePath in ${patchFile}`);
console.log(`backup: ${backup}`);
console.log('restart DSH Desktop for the change to take effect, then run ego_doctor');
console.log('(the next version sync stops a running agent browser; or run: pkill -f "ego-lite-linux/profile")');

async function uniqueBackupPath(file) {
  const base = `${file}.bak.${timestamp()}`;
  let candidate = base;
  for (let n = 1; existsSync(candidate); n += 1) {
    candidate = `${base}-${n}`;
  }
  return candidate;
}

function timestamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${String(d.getMilliseconds()).padStart(3, '0')}`;
}
