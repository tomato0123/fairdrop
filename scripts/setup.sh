#!/usr/bin/env bash
# One-shot local setup for macOS / Linux (the Windows equivalent is scripts/setup-sdk.ps1).
#   1. clone meta-earth-js-sdk at the pinned commit (it is not published on npm) and build it
#   2. npm install the workspace
#   3. create .env from .env.example with random secrets and ME_ID_MODE=demo (only if .env is missing)
# Re-running is safe: existing SDK checkout and .env are kept.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SDK_DIR="$ROOT/vendor/meta-earth-js-sdk"
REPO_URL="https://github.com/openmetaearth/meta-earth-js-sdk.git"
EXPECTED_COMMIT="a56f3e936396de8689c2fc8667ad7306765eee9f"

need() { command -v "$1" >/dev/null 2>&1 || { echo "Missing required tool: $1" >&2; exit 1; }; }
need git; need node; need npm

if [ ! -d "$SDK_DIR/.git" ]; then
  echo "Cloning $REPO_URL ..."
  git clone --quiet "$REPO_URL" "$SDK_DIR"
fi
git -C "$SDK_DIR" fetch --quiet origin
git -C "$SDK_DIR" checkout --quiet "$EXPECTED_COMMIT"
ACTUAL="$(git -C "$SDK_DIR" rev-parse HEAD)"
if [ "$ACTUAL" != "$EXPECTED_COMMIT" ]; then
  echo "SDK commit mismatch: expected $EXPECTED_COMMIT, got $ACTUAL" >&2
  exit 1
fi
echo "Verified SDK commit $ACTUAL"

echo "Installing and building the SDK ..."
npm install --legacy-peer-deps --prefix "$SDK_DIR" --silent
npm run build --prefix "$SDK_DIR" --silent

echo "Installing workspace dependencies ..."
(cd "$ROOT" && npm install --silent)

if [ ! -f "$ROOT/.env" ]; then
  echo "Creating .env with random demo secrets (ME_ID_MODE=demo, no database) ..."
  node - "$ROOT" <<'NODE'
const fs = require('node:fs');
const crypto = require('node:crypto');
const root = process.argv[2];
let env = fs.readFileSync(`${root}/.env.example`, 'utf8');
for (const key of ['SESSION_SECRET', 'QUEUE_HMAC_SECRET', 'QR_HMAC_SECRET', 'PARTICIPANT_HMAC_SECRET']) {
  env = env.replace(new RegExp(`^${key}=.*$`, 'm'), `${key}=${crypto.randomBytes(24).toString('hex')}`);
}
env = env.replace(/^ME_ID_MODE=.*$/m, 'ME_ID_MODE=demo');
// Without a running PostgreSQL the DB integration tests are skipped instead of failing.
env = env.replace(/^DATABASE_URL=.*$/m, 'DATABASE_URL=');
fs.writeFileSync(`${root}/.env`, env, { mode: 0o600 });
NODE
else
  echo ".env already exists; left unchanged."
fi

echo
echo "Done. Next:"
echo "  npx tsx apps/api/src/server.ts                 # API on http://localhost:4000"
echo "  npm --workspace @fairdrop/web run dev          # web on http://localhost:3000"
