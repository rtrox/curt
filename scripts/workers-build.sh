#!/bin/sh
# Build and deploy for Cloudflare Workers Builds. Each Worker is connected with its own root directory
# (workers/admin or workers/redirect), and Workers Builds runs these from there:
#   Build command:  sh ../../scripts/workers-build.sh build
#   Deploy command: sh ../../scripts/workers-build.sh deploy
# Deploy needs CURT_DEPLOY_ENV, a build secret holding the variables file for deploy-config.mjs, base64-encoded:
#   base64 -w0 my.env    (on macOS: base64 -i my.env)
# CURT_DRY_RUN=1 prints the wrangler commands instead of running them.
set -eu

worker=$(basename "$PWD")
root=$(cd ../.. && pwd)
export WRANGLER_SEND_METRICS=false

case "$worker" in
  admin | redirect) ;;
  *) echo "Run this from workers/admin or workers/redirect, not $PWD" >&2; exit 2 ;;
esac

run() {
  if [ "${CURT_DRY_RUN:-}" = 1 ]; then echo "would run: $*"; else "$@"; fi
}

case "${1:-}" in
  build)
    # Every test runs before either Worker deploys, so a red main branch never reaches Cloudflare.
    cd "$root"
    npm ci
    npm run build
    npm test
    ;;
  deploy)
    if [ -z "${CURT_DEPLOY_ENV:-}" ]; then
      echo "CURT_DEPLOY_ENV is not set. Add it as a build secret: the variables file, base64-encoded." >&2
      exit 1
    fi
    env_file=$(mktemp)
    trap 'rm -f "$env_file"' EXIT
    if ! printf '%s' "$CURT_DEPLOY_ENV" | base64 -d > "$env_file" 2>/dev/null || [ ! -s "$env_file" ]; then
      echo "CURT_DEPLOY_ENV is not valid base64" >&2
      exit 1
    fi
    (cd "$root" && node --env-file="$env_file" scripts/deploy-config.mjs)
    # Only the admin Worker applies migrations. The two builds run separately and in no set order, so a
    # redirect change that needs a new migration must land after the commit that adds the migration.
    if [ "$worker" = admin ]; then
      run npx wrangler d1 migrations apply DB --remote -c wrangler.deploy.local.jsonc
    fi
    run npx wrangler deploy -c wrangler.deploy.local.jsonc
    ;;
  *)
    echo "Usage: sh ../../scripts/workers-build.sh build|deploy" >&2
    exit 2
    ;;
esac
