import test from 'node:test';
import assert from 'node:assert/strict';
import { removeChromePath, setChromePath } from '../lib/patch.mjs';

const BINARY = '/Users/demo/Library/Application Support/dsh-desktop/harness/vendor/chrome-headless-shell-mac-arm64/chrome-headless-shell';

const FOLDED = [
  '- id: ego-browser',
  '  name: dsh-ego-browser',
  '  config:',
  '    headless: true',
  '    chromePath: /Users/demo/Library/Application',
  '      Support/dsh-desktop/harness/vendor/chrome-headless-shell-mac-arm64/chrome-headless-shell',
  '    useMockKeychain: false',
  '- id: other',
  '  name: other-plugin',
  '  config: {}',
  '',
].join('\n');

test('replaces a folded chromePath without leaving continuation lines', () => {
  const out = setChromePath(FOLDED, BINARY);
  assert.match(out, /^    chromePath: "\/Users\/demo\/Library\/Application Support\/dsh-desktop\/harness\/vendor\/chrome-headless-shell-mac-arm64\/chrome-headless-shell"$/mu);
  assert.doesNotMatch(out, /Application\n\s+Support/u);
  assert.match(out, /^    headless: true$/mu);
  assert.match(out, /^    useMockKeychain: false$/mu);
  assert.match(out, /^- id: other$/mu);
  assert.doesNotMatch(out, /^\s+Support\//mu);
});

test('removing chromePath also removes folded continuation lines', () => {
  const out = removeChromePath(FOLDED);
  assert.doesNotMatch(out, /chromePath/u);
  assert.doesNotMatch(out, /^\s+Support\//mu);
  assert.match(out, /^    headless: true$/mu);
  assert.match(out, /^    useMockKeychain: false$/mu);
  assert.match(out, /^- id: other$/mu);
});

test('removing chromePath leaves entries without it untouched', () => {
  const text = '- id: other\n  name: x\n  config: {}\n';
  assert.equal(removeChromePath(text), text);
});

test('setChromePath is idempotent', () => {
  const once = setChromePath(FOLDED, BINARY);
  assert.equal(setChromePath(once, BINARY), once);
  assert.equal(removeChromePath(removeChromePath(FOLDED)), removeChromePath(FOLDED));
});

test('adds chromePath to an existing entry that has none', () => {
  const text = '- id: ego-browser\n  name: dsh-ego-browser\n  config:\n    headless: true\n';
  const out = setChromePath(text, BINARY);
  assert.match(out, /^  config:\n    chromePath: ".*"$/mu);
  assert.match(out, /^    headless: true$/mu);
});

test('escapes backslashes for Windows-style paths', () => {
  const text = '- id: ego-browser\n  name: dsh-ego-browser\n  config:\n    headless: true\n';
  const out = setChromePath(text, 'C:\\Program Files\\Chrome\\chrome-headless-shell.exe');
  assert.match(out, /chromePath: "C:\\\\Program Files\\\\Chrome\\\\chrome-headless-shell\.exe"/u);
});

test('appends a new ego-browser entry when missing', () => {
  const text = '- id: other\n  name: x\n';
  const out = setChromePath(text, BINARY);
  assert.match(out, /^- id: ego-browser$/mu);
  assert.match(out, /^  name: dsh-ego-browser$/mu);
  assert.match(out, /^  config:$/mu);
  assert.match(out, /^    chromePath: /mu);
});
