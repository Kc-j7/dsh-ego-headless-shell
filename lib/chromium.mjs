/**
 * Chrome / chrome-headless-shell plumbing.
 *
 * The agent browser (ego-lite, used by dsh-ego-browser) can run its Chromium on
 * Google Chrome.app. On macOS that binary registers itself as a Foreground GUI
 * application even in --headless=new mode, so it leaves a Dock tile that cannot
 * be dismissed (crbug 458409060). Chrome for Testing's chrome-headless-shell is
 * a bare command line binary with no app bundle, hence no Dock tile.
 *
 * The catch: chrome-headless-shell is a separate download whose version must
 * track the installed Google Chrome, otherwise you keep re-downloading it by
 * hand after every Chrome update. This module finds the matching CfT build,
 * downloads it, and swaps it in atomically.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import {
  chmod, mkdir, mkdtemp, open, readFile, readdir, rename, rm, writeFile,
} from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const KNOWN_GOOD = 'https://googlechromelabs.github.io/chrome-for-testing/known-good-versions-with-downloads.json';
const CFT_BASE = 'https://storage.googleapis.com/chrome-for-testing-public';

const MAC_CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const STATUS_FILE = 'ego-headless-shell-sync.json';
const EGO_RUNTIME = join('runtime', 'ego-linux', 'bin', 'ego-browser.mjs');
const EGO_PROFILE_MARKER = 'ego-lite-linux/profile';

const FETCH_TIMEOUT_MS = 30_000;
const DOWNLOAD_TIMEOUT_MS = 5 * 60_000;
const STOP_TIMEOUT_MS = 20_000;
const TERM_WAIT_MS = 5_000;

/** Resolve DSH_HOME the way the desktop build lays it out. */
export function dshHome() {
  return process.env.DSH_HOME
    || join(homedir(), 'Library', 'Application Support', 'dsh-desktop', 'harness');
}

/** CfT platform id for this machine. */
export function cftPlatform(platform = process.platform, arch = process.arch) {
  if (platform === 'darwin') return arch === 'arm64' ? 'mac-arm64' : 'mac-x64';
  if (platform === 'linux') return arch === 'arm64' ? 'linux-arm64' : 'linux64';
  if (platform === 'win32') return arch === 'arm64' ? 'win-arm64' : 'win64';
  throw new Error(`unsupported platform: ${platform}/${arch}`);
}

export function shellSuffix(platform = process.platform, arch = process.arch) {
  const p = cftPlatform(platform, arch);
  return `chrome-headless-shell-${p}`;
}

/** Directory that holds the unpacked headless shell (stable across versions). */
export function shellDir(home = dshHome()) {
  return join(home, 'vendor', shellSuffix());
}

export function shellBinary(home = dshHome()) {
  return join(shellDir(home), 'chrome-headless-shell');
}

export function shellVersionFile(home = dshHome()) {
  return join(shellDir(home), 'version.json');
}

/** Last background-sync result, written for diagnosis. */
export function syncStatusFile(home = dshHome()) {
  return join(home, 'vendor', STATUS_FILE);
}

/** Write the last sync result (best effort, never throws). */
export async function writeSyncStatus(home = dshHome(), payload = {}) {
  try {
    await mkdir(join(home, 'vendor'), { recursive: true });
    await writeFile(
      syncStatusFile(home),
      `${JSON.stringify({ at: new Date().toISOString(), ...payload }, null, 2)}\n`,
    );
  } catch { /* status is diagnostic only */ }
}

/**
 * Installed Google Chrome version, or null when Chrome is not installed.
 * The Info.plist is looked up next to the given binary so `--chrome` works
 * with Chrome installed outside /Applications.
 */
export async function chromeVersion(binary = MAC_CHROME) {
  if (!existsSync(binary)) return null;
  if (process.platform === 'darwin') {
    const plistPath = join(dirname(binary), '..', 'Info.plist');
    if (existsSync(plistPath)) {
      const plist = await readFile(plistPath, 'utf8').catch(() => '');
      const m = plist.match(/<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/u);
      if (m) return m[1].trim();
    }
  }
  try {
    const out = await run(binary, ['--version']);
    const m = out.match(/(\d+\.\d+\.\d+\.\d+)/u);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

/** Version of the shell currently on disk (from version.json, else --version). */
export async function installedShellVersion(home = dshHome()) {
  const bin = shellBinary(home);
  if (!existsSync(bin)) return null;
  try {
    const meta = JSON.parse(await readFile(shellVersionFile(home), 'utf8'));
    if (meta?.shellVersion) return meta.shellVersion;
  } catch { /* fall through to probing the binary */ }
  try {
    const out = await run(bin, ['--version']);
    const m = out.match(/(\d+\.\d+\.\d+\.\d+)/u);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

/**
 * Pick the CfT build whose version best matches `target`.
 * Exact build first, then the newest build of the same major that is not newer
 * than the installed Chrome, finally the newest of the same major.
 */
export function pickBuild(versions, target, platform = cftPlatform()) {
  const hasShell = (v) => (v.downloads?.['chrome-headless-shell'] ?? []).some((d) => d.platform === platform);
  const usable = versions.filter(hasShell);
  const exact = usable.find((v) => v.version === target);
  if (exact) return { ...exact, exact: true };
  const major = target.split('.')[0];
  const same = usable
    .filter((v) => v.version.startsWith(`${major}.`))
    .sort((a, b) => cmpVersion(b.version, a.version));
  if (same.length === 0) return null;
  const notNewer = same.find((v) => cmpVersion(v.version, target) <= 0);
  return { ...(notNewer ?? same[0]), exact: false };
}

export function cmpVersion(a, b) {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** True when an HTTP HEAD for `url` succeeds within the timeout. */
export async function urlExists(url, timeoutMs = FETCH_TIMEOUT_MS) {
  try {
    const res = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(timeoutMs) });
    return res.ok;
  } catch {
    return false;
  }
}

/** Download the headless shell zip for a build into `destZip`. */
export async function downloadBuild(build, platform = cftPlatform(), destZip) {
  const entry = (build.downloads?.['chrome-headless-shell'] ?? [])
    .find((d) => d.platform === platform);
  if (!entry) throw new Error(`no chrome-headless-shell download for ${platform} in ${build.version}`);
  const res = await fetch(entry.url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`GET ${entry.url} -> HTTP ${res.status}`);
  // Stream to disk: the archive is large and this machine may be memory-tight.
  const hash = createHash('sha256');
  let bytes = 0;
  if (!res.body) throw new Error(`GET ${entry.url} returned no body`);
  const hashing = new Transform({
    transform(chunk, _encoding, callback) {
      hash.update(chunk);
      bytes += chunk.length;
      callback(null, chunk);
    },
  });
  try {
    await pipeline(Readable.fromWeb(res.body), hashing, createWriteStream(destZip));
    const handle = await open(destZip, 'r');
    try {
      const head = Buffer.alloc(2);
      await handle.read(head, 0, 2, 0);
      if (bytes < 4 || head[0] !== 0x50 || head[1] !== 0x4b) {
        throw new Error(`GET ${entry.url} did not return a zip (${bytes} bytes)`);
      }
    } finally {
      await handle.close();
    }
  } catch (err) {
    await rm(destZip, { force: true }).catch(() => {});
    throw err;
  }
  return { url: entry.url, bytes, sha: hash.digest('hex') };
}

/**
 * Replace the on-disk shell with `zipPath` (atomically, with a rollback copy).
 * Returns the installed version reported by the new binary.
 */
export async function swapIn(zipPath, home = dshHome()) {
  const dir = shellDir(home);
  const parent = dirname(dir);
  await mkdir(parent, { recursive: true });

  // Recover/clean up leftovers from an interrupted earlier swap. An `.old-*`
  // directory is only redundant when the live directory exists; if the swap
  // crashed between the two renames it is the only copy of the binary.
  const oldPrefix = `${basename(dir)}.old-`;
  const olds = (await readdir(parent).catch(() => []))
    .filter((name) => name.startsWith(oldPrefix))
    .sort();
  if (!existsSync(dir) && olds.length > 0) {
    await rename(join(parent, olds.pop()), dir).catch(() => {});
  }
  for (const name of olds) {
    await rm(join(parent, name), { recursive: true, force: true }).catch(() => {});
  }

  const staging = await mkdtemp(join(tmpdir(), 'chs-swap-'));
  try {
    await run('unzip', ['-qo', zipPath, '-d', staging]);
    const unpacked = (await readdir(staging)).find((n) => n.startsWith('chrome-headless-shell'));
    if (!unpacked) throw new Error('unexpected zip layout (no chrome-headless-shell-* directory)');
    const newDir = join(staging, unpacked);
    const bin = join(newDir, 'chrome-headless-shell');
    if (!existsSync(bin)) throw new Error('unexpected zip layout (no chrome-headless-shell binary)');
    await chmod(bin, 0o755);
    const version = (await run(bin, ['--version'])).match(/(\d+\.\d+\.\d+\.\d+)/u)?.[1];
    if (!version) throw new Error('new chrome-headless-shell did not report a version');

    const old = `${dir}.old-${Date.now()}`;
    const hadOld = existsSync(dir);
    if (hadOld) await rename(dir, old);
    try {
      await rename(newDir, dir);
    } catch (err) {
      if (hadOld) await rename(old, dir).catch(() => {});
      throw err;
    }
    try {
      await writeFile(
        shellVersionFile(home),
        `${JSON.stringify({ shellVersion: version, updatedAt: new Date().toISOString() }, null, 2)}\n`,
      );
    } catch (err) {
      await rm(dir, { recursive: true, force: true }).catch(() => {});
      if (hadOld) await rename(old, dir).catch(() => {});
      throw err;
    }
    if (hadOld) await rm(old, { recursive: true, force: true }).catch(() => {});
    return version;
  } finally {
    await rm(staging, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Stop any running ego-lite browser so the next launch uses the new binary.
 *
 * Preferred order: the vendored runtime's own `--stop` (graceful CDP close,
 * SIGTERM fallback, state cleanup), then the pid recorded in browser.json,
 * finally the old pkill-by-profile marker as a last resort.
 */
export async function stopAgentBrowser({ profileMarker = EGO_PROFILE_MARKER } = {}) {
  if (await stopViaBundledRuntime()) return true;
  if (await stopViaBrowserState()) return true;
  return pkillByMarker(profileMarker);
}

/** Run the installed dsh-ego-browser runtime's `--stop`, if it can be found. */
async function stopViaBundledRuntime(home = dshHome()) {
  const script = await findEgoRuntime(home);
  if (!script) return false;
  try {
    const out = await run(process.execPath, [script, '--stop'], { timeout: STOP_TIMEOUT_MS });
    if (/did not exit/u.test(out)) return false;
    return /backing browser (?:was )?stopped|no backing browser was running/u.test(out);
  } catch {
    return false;
  }
}

async function findEgoRuntime(home) {
  const candidates = [];
  const profileDir = process.env.DSH_PROFILE_DIR
    || join(home, 'profiles', process.env.DSH_PROFILE || 'desktop');
  candidates.push(join(profileDir, 'node_modules', 'dsh-ego-browser', EGO_RUNTIME));

  const profilesDir = join(home, 'profiles');
  for (const name of await readdir(profilesDir).catch(() => [])) {
    if (name.startsWith('.')) continue;
    candidates.push(join(profilesDir, name, 'node_modules', 'dsh-ego-browser', EGO_RUNTIME));
  }
  const liveDir = join(profilesDir, '.generations', 'live');
  for (const name of await readdir(liveDir).catch(() => [])) {
    if (!name.startsWith('dsh-ego-browser+')) continue;
    candidates.push(join(liveDir, name, 'node_modules', 'dsh-ego-browser', EGO_RUNTIME));
  }
  return candidates.find((p) => existsSync(p)) ?? null;
}

/** SIGTERM the pid in ego-lite's browser.json and wait for it to exit. */
async function stopViaBrowserState() {
  const stateFile = join(egoStateDir(), 'browser.json');
  let state;
  try {
    state = JSON.parse(await readFile(stateFile, 'utf8'));
  } catch {
    return false;
  }
  const pid = state?.pid;
  if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid) return false;
  try {
    process.kill(pid, 0);
  } catch (err) {
    return false;
  }
  if (process.platform !== 'win32') {
    // A stale browser.json could point at a recycled pid; only signal a process
    // that still looks like our browser.
    try {
      const cmd = await run('ps', ['-p', String(pid), '-o', 'command='], { timeout: 5_000 });
      if (!cmd.includes('ego-lite-linux')) return false;
    } catch {
      return false;
    }
  }
  try {
    process.kill(pid, 'SIGTERM');
  } catch (err) {
    return err.code === 'ESRCH';
  }
  if (!(await waitForExit(pid, TERM_WAIT_MS))) return false;
  await rm(stateFile, { force: true }).catch(() => {});
  await clearProfileLocks();
  return true;
}

function egoStateDir() {
  if (process.env.EGO_LINUX_STATE_DIR) return process.env.EGO_LINUX_STATE_DIR;
  if (process.platform === 'win32') {
    return join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'ego-lite-linux');
  }
  return join(process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'ego-lite-linux');
}

async function clearProfileLocks() {
  const profileDir = process.env.EGO_LINUX_PROFILE
    || (process.platform === 'win32'
      ? join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'ego-lite-linux', 'profile')
      : join(process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'ego-lite-linux', 'profile'));
  for (const name of ['SingletonLock', 'SingletonCookie', 'SingletonSocket']) {
    await rm(join(profileDir, name), { force: true }).catch(() => {});
  }
}

async function waitForExit(pid, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      process.kill(pid, 0);
    } catch (err) {
      if (err.code === 'ESRCH') return true;
    }
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

function pkillByMarker(marker) {
  return new Promise((resolve) => {
    try {
      const res = spawn('pkill', ['-f', marker], { stdio: 'ignore' });
      res.on('error', () => resolve(false));
      res.on('exit', (code) => resolve(code === 0));
    } catch {
      resolve(false);
    }
  });
}

/** Fetch the CfT build index. */
export async function fetchBuildIndex() {
  const res = await fetch(KNOWN_GOOD, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`GET ${KNOWN_GOOD} -> HTTP ${res.status}`);
  const data = await res.json();
  return data.versions ?? [];
}

/** Run a command, return trimmed stdout; rejects on non-zero exit. */
export function run(file, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { ...opts, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', reject);
    child.on('exit', (code, signal) => {
      if (code === 0) resolve(out.trim());
      else {
        const how = signal ? `killed by ${signal}` : `exited ${code}`;
        reject(new Error(`${basename(file)} ${how}: ${err.trim() || out.trim()}`));
      }
    });
  });
}
