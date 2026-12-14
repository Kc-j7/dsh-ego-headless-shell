import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cftPlatform, chromeVersion, cmpVersion, downloadBuild, pickBuild } from '../lib/chromium.mjs';

const mk = (version, platforms = ['mac-arm64']) => ({
  version,
  downloads: {
    'chrome-headless-shell': platforms.map((platform) => ({ platform, url: `https://example.test/${version}/${platform}.zip` })),
  },
});

test('cmpVersion compares numeric components', () => {
  assert.ok(cmpVersion('151.0.2.1', '151.0.1.9') > 0);
  assert.ok(cmpVersion('150.9.9.9', '151.0.0.0') < 0);
  assert.equal(cmpVersion('151.0.2.1', '151.0.2.1'), 0);
});

test('cftPlatform maps the supported machines', () => {
  assert.equal(cftPlatform('darwin', 'arm64'), 'mac-arm64');
  assert.equal(cftPlatform('darwin', 'x64'), 'mac-x64');
  assert.equal(cftPlatform('linux', 'arm64'), 'linux-arm64');
  assert.equal(cftPlatform('win32', 'x64'), 'win64');
  assert.throws(() => cftPlatform('sunos', 'sparc'), /unsupported platform/u);
});

test('pickBuild prefers exact, then newest not-newer same major', () => {
  const versions = [
    mk('150.0.1.2'),
    mk('151.0.1.2'),
    mk('151.0.2.1'),
    mk('151.0.1.2', ['linux64']),
    mk('152.0.0.1'),
  ];
  assert.equal(pickBuild(versions, '151.0.2.1', 'mac-arm64').exact, true);
  const near = pickBuild(versions, '151.0.9.9', 'mac-arm64');
  assert.equal(near.version, '151.0.2.1');
  assert.equal(near.exact, false);
  assert.equal(pickBuild(versions, '149.0.0.1', 'mac-arm64'), null);
  assert.equal(pickBuild(versions, '151.0.2.1', 'linux64').version, '151.0.1.2');
});

test('downloadBuild streams to disk, hashes, and rejects non-zip bodies', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'chs-dl-'));
  const zip = Buffer.from('PK\x03\x04fake-zip-payload');
  const server = createServer((req, res) => {
    res.writeHead(req.url === '/good' ? 200 : 200);
    res.end(req.url === '/good' ? zip : 'not a zip');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const build = {
      version: '1.2.3.4',
      downloads: { 'chrome-headless-shell': [{ platform: 'mac-arm64', url: `${base}/good` }] },
    };
    const out = await downloadBuild(build, 'mac-arm64', join(dir, 'ok.zip'));
    assert.equal(out.bytes, zip.length);
    assert.equal(out.sha, createHash('sha256').update(zip).digest('hex'));
    assert.deepEqual(await readFile(join(dir, 'ok.zip')), zip);

    const bad = { ...build, downloads: { 'chrome-headless-shell': [{ platform: 'mac-arm64', url: `${base}/bad` }] } };
    await assert.rejects(downloadBuild(bad, 'mac-arm64', join(dir, 'bad.zip')), /did not return a zip/u);
    await assert.rejects(readFile(join(dir, 'bad.zip')), { code: 'ENOENT' });
  } finally {
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('chromeVersion reads the Info.plist next to a custom Chrome binary', {
  skip: process.platform !== 'darwin',
}, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'chs-chrome-'));
  try {
    const macos = join(dir, 'Fake Chrome.app', 'Contents', 'MacOS');
    await mkdir(macos, { recursive: true });
    const bin = join(macos, 'Fake Chrome');
    await writeFile(bin, '');
    await writeFile(
      join(dir, 'Fake Chrome.app', 'Contents', 'Info.plist'),
      '<plist><dict><key>CFBundleShortVersionString</key><string>999.1.2.3</string></dict></plist>',
    );
    assert.equal(await chromeVersion(bin), '999.1.2.3');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('chromeVersion falls back to --version when no Info.plist exists', {
  skip: process.platform === 'win32',
}, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'chs-chrome-'));
  try {
    const bin = join(dir, 'fake-chrome');
    await writeFile(bin, '#!/bin/sh\necho "Fake Chrome 123.4.5.6"\n');
    await chmod(bin, 0o755);
    assert.equal(await chromeVersion(bin), '123.4.5.6');
    assert.equal(await chromeVersion(join(dir, 'missing')), null);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
