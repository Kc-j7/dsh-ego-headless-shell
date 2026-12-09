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
import { mkdtemp, mkdir, readFile, rename, rm, writeFile, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, basename } from 'node:path';

const KNOWN_GOOD = 'https://googlechromelabs.github.io/chrome-for-testing/known-good-versions-with-downloads.json';
const CFT_BASE = 'https://storage.googleapis.com/chrome-for-testing-public';

const MAC_CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const MAC_INFO = '/Applications/Google Chrome.app/Contents/Info.plist';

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

/** Installed Google Chrome version, or null when Chrome is not installed. */
export async function chromeVersion(binary = MAC_CHROME) {
  if (!existsSync(binary)) return null;
  if (process.platform === 'darwin' && existsSync(MAC_INFO)) {
    const plist = await readFile(MAC_INFO, 'utf8').catch(() => '');
    const m = plist.match(/<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/u);
    if (m) return m[1].trim();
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

/** Download the headless shell zip for a build into `destZip`. */
export async function downloadBuild(build, platform = cftPlatform(), destZip) {
  const entry = (build.downloads?.['chrome-headless-shell'] ?? [])
    .find((d) => d.platform === platform);
  if (!entry) throw new Error(`no chrome-headless-shell download for ${platform} in ${build.version}`);
  const res = await fetch(entry.url);
  if (!res.ok) throw new Error(`GET ${entry.url} -> HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  await writeFile(destZip, buf);
  return {
    url: entry.url,
    bytes: buf.length,
    sha: createHash('sha256').update(buf).digest('hex'),
  };
}

/**
 * Replace the on-disk shell with `zipPath` (atomically, with a rollback copy).
 * Returns the installed version reported by the new binary.
 */
export async function swapIn(zipPath, home = dshHome()) {
  const dir = shellDir(home);
  const staging = await mkdtemp(join(tmpdir(), 'chs-swap-'));
  await run('unzip', ['-qo', zipPath, '-d', staging]);
  const unpacked = (await readdir(staging)).find((n) => n.startsWith('chrome-headless-shell'));
  if (!unpacked) throw new Error('unexpected zip layout (no chrome-headless-shell-* directory)');
  const newDir = join(staging, unpacked);
  const bin = join(newDir, 'chrome-headless-shell');
  if (!existsSync(bin)) throw new Error('unexpected zip layout (no chrome-headless-shell binary)');
  await run('chmod', ['+x', bin]);
  const version = (await run(bin, ['--version'])).match(/(\d+\.\d+\.\d+\.\d+)/u)?.[1] ?? 'unknown';

  const old = `${dir}.old-${Date.now()}`;
  if (existsSync(dir)) await rename(dir, old);
  await mkdir(join(dir, '..'), { recursive: true });
  await rename(newDir, dir).catch(async (err) => {
    if (existsSync(old)) await rename(old, dir).catch(() => {});
    throw err;
  });
  await writeFile(shellVersionFile(home), JSON.stringify({ shellVersion: version, updatedAt: new Date().toISOString() }, null, 2));
  await rm(staging, { recursive: true, force: true }).catch(() => {});
  if (existsSync(old)) await rm(old, { recursive: true, force: true }).catch(() => {});
  return version;
}

/** Stop any running ego-lite browser so the next launch uses the new binary. */
export function stopAgentBrowser(profileMarker = 'ego-lite-linux/profile') {
  try {
    const res = spawn('pkill', ['-f', profileMarker], { stdio: 'ignore' });
    return new Promise((resolve) => res.on('exit', (code) => resolve(code === 0)));
  } catch {
    return Promise.resolve(false);
  }
}

/** Fetch the CfT build index (cached for the process). */
export async function fetchBuildIndex() {
  const res = await fetch(KNOWN_GOOD);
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
    child.on('exit', (code) => {
      if (code === 0) resolve(out.trim());
      else reject(new Error(`${basename(file)} exited ${code}: ${err.trim() || out.trim()}`));
    });
  });
}
