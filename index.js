/**
 * dsh-ego-headless-shell — keep the agent browser's headless Chromium in sync
 * with the installed Google Chrome.
 *
 * Why this exists: on macOS, Google Chrome.app registers itself as a Foreground
 * GUI application even under --headless=new, so the agent browser leaves an
 * undismissable Dock tile (crbug 458409060). Chrome for Testing's
 * chrome-headless-shell is a bare binary with no app bundle — no Dock tile — but
 * it is a separate download that must track the installed Chrome version.
 *
 * This plugin runs the sync once per DSH start, in the background, and only
 * when the versions disagree.
 */
import { spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { dshHome } from './lib/chromium.mjs';

export const name = 'ego-headless-shell-sync';

export function apply(ctx) {
  const script = fileURLToPath(new URL('./bin/sync.mjs', import.meta.url));
  const logPath = join(dshHome(), 'logs', 'ego-headless-shell-sync.log');

  ctx.effect(() => {
    let child;
    let logFd;
    try {
      mkdirSync(dirname(logPath), { recursive: true });
      logFd = openSync(logPath, 'a');
      child = spawn(process.execPath, [script, '--quiet'], {
        detached: true,
        stdio: ['ignore', logFd, logFd],
        windowsHide: true,
      });
      child.on('error', (err) => {
        ctx.logger?.('ego-headless-shell')?.warn?.(`sync could not start: ${err.message}`);
      });
      child.unref();
    } catch (err) {
      ctx.logger?.('ego-headless-shell')?.warn?.(`sync could not start: ${err.message}`);
    } finally {
      if (logFd !== undefined) {
        try { closeSync(logFd); } catch { /* already closed */ }
      }
    }
    return () => {
      try { child?.kill(); } catch { /* already gone */ }
    };
  });

  ctx.logger?.('ego-headless-shell')?.info?.(`version sync running in the background (log: ${logPath})`);
}
