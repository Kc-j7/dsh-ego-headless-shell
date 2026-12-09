#!/usr/bin/env node
/**
 * Sync chrome-headless-shell with the installed Google Chrome.
 *
 * Usage:
 *   node bin/sync.mjs             # ensure the shell matches Chrome (downloads if needed)
 *   node bin/sync.mjs --check     # report only; exit 2 when the shell is stale/missing
 *   node bin/sync.mjs --force     # re-download even when versions already match
 *   node bin/sync.mjs --json      # machine-readable result on stdout
 *   node bin/sync.mjs --home DIR  # override DSH_HOME (the harness data directory)
 */
import {
  chromeVersion,
  installedShellVersion,
  shellBinary,
  shellSuffix,
  fetchBuildIndex,
  pickBuild,
  downloadBuild,
  swapIn,
  stopAgentBrowser,
  dshHome,
} from '../lib/chromium.mjs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const value = (name) => {
  const i = argv.indexOf(name);
  return i === -1 ? undefined : argv[i + 1];
};

const checkOnly = flag('--check');
const force = flag('--force');
const quiet = flag('--quiet') || flag('--json');
const json = flag('--json');
const home = value('--home') || dshHome();

const say = (msg) => { if (!quiet) console.log(msg); };

async function main() {
  const chrome = await chromeVersion(value('--chrome'));
  if (!chrome) {
    throw new Error('Google Chrome was not found (expected /Applications/Google Chrome.app). Install Chrome first.');
  }
  const installed = await installedShellVersion(home);
  const result = {
    home,
    dir: shellSuffix(),
    chromeVersion: chrome,
    installedShellVersion: installed,
    required: false,
    downloaded: null,
  };

  if (!force && installed && installed.split('.')[0] === chrome.split('.')[0]
      && cmpMajorMinor(installed, chrome) >= 0) {
    say(`ok: chrome ${chrome} / shell ${installed} — nothing to do`);
    return finish(result, 0);
  }

  const index = await fetchBuildIndex();
  const platform = cftPlatform();
  let build = pickBuild(index, chrome, platform);
  // CfT's index can lag a freshly shipped Chrome build; the storage URL usually
  // exists already, so probe it before falling back to "nearest same major".
  if (build && !build.exact) {
    const exactUrl = `https://storage.googleapis.com/chrome-for-testing-public/${chrome}/${platform}/chrome-headless-shell-${platform}.zip`;
    const head = await fetch(exactUrl, { method: 'HEAD' }).catch(() => null);
    if (head?.ok) build = { version: chrome, exact: true, downloads: { 'chrome-headless-shell': [{ platform, url: exactUrl }] } };
  }
  if (!build) throw new Error(`no chrome-headless-shell build found for Chrome ${chrome}`);
  const entry = (build.downloads?.['chrome-headless-shell'] ?? []).find((d) => d.platform === platform);
  if (!entry) throw new Error(`no ${platform} chrome-headless-shell build for ${build.version}`);

  result.required = true;
  result.target = build.version;
  result.exact = build.exact;
  result.url = entry.url;

  if (checkOnly) {
    say(`stale: chrome ${chrome} / shell ${installed ?? 'missing'} -> ${build.version}${build.exact ? '' : ' (nearest same major)'}`);
    return finish(result, 2);
  }

  say(`syncing chrome ${chrome} -> chrome-headless-shell ${build.version}${build.exact ? '' : ' (nearest same major)'}`);
  const work = await mkdtemp(join(tmpdir(), 'chs-sync-'));
  try {
    const zip = join(work, 'chrome-headless-shell.zip');
    const dl = await downloadBuild(build, platform, zip);
    result.downloaded = { url: dl.url, bytes: dl.bytes, sha256: dl.sha };
    const version = await swapIn(zip, home);
    result.shellVersion = version;
    const stopped = await stopAgentBrowser();
    result.stoppedRunningBrowser = stopped;
    say(`installed chrome-headless-shell ${version} at ${shellBinary(home)}`);
  } finally {
    await rm(work, { recursive: true, force: true }).catch(() => {});
  }
  return finish(result, 0);
}

function cmpMajorMinor(a, b) {
  const pa = a.split('.').slice(0, 2).map(Number);
  const pb = b.split('.').slice(0, 2).map(Number);
  for (let i = 0; i < 2; i += 1) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

function finish(result, code) {
  if (json) console.log(JSON.stringify(result, null, 2));
  else if (!quiet) console.log(`chrome=${result.chromeVersion} shell=${result.shellVersion ?? result.installedShellVersion ?? 'none'} home=${result.home}`);
  return code;
}

import { cftPlatform } from '../lib/chromium.mjs';

main().then((code) => process.exit(code)).catch((err) => {
  console.error(`sync failed: ${err.message}`);
  process.exit(1);
});
