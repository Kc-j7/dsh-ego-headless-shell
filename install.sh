#!/bin/sh
# One-shot setup for dsh-ego-headless-shell.
#
#   sh install.sh
#
# 1. downloads a chrome-headless-shell matching your Google Chrome
# 2. points dsh-ego-browser at it (backup + idempotent patch edit)
# 3. prints the last manual step (adding this directory as a DSH plugin)
set -eu
cd "$(dirname "$0")"

NODE="${NODE:-node}"
if ! command -v "$NODE" >/dev/null 2>&1; then
  echo "node not found — install Node.js 24.9+ first." >&2
  exit 1
fi

if ! "$NODE" -e 'const [major, minor] = process.versions.node.split(".").map(Number); process.exit(major > 24 || (major === 24 && minor >= 9) ? 0 : 1)'; then
  echo "Node.js >= 24.9 required (found $("$NODE" -v))." >&2
  exit 1
fi

echo "==> syncing chrome-headless-shell with the installed Google Chrome"
"$NODE" bin/sync.mjs

echo
echo "==> pointing dsh-ego-browser at the managed binary"
"$NODE" bin/link.mjs

cat <<'EOF'

Next steps (once):
  1. Restart DSH Desktop.
  2. Open Plugins and add this directory as a local plugin, so the version
     sync also runs automatically on every DSH start:
        /absolute/path/to/dsh-ego-headless-shell
     (or let the DSH assistant run plugin_manager install_bundle with that path)
  3. Check with ego_doctor — "browser binary" should point at
     <DSH_HOME>/vendor/chrome-headless-shell-*/chrome-headless-shell
EOF
