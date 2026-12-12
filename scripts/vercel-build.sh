#!/usr/bin/env bash
# Vercel build step. Preview deployments migrate their (preview-only) database and seed the labelled demo
# workspace first. Production builds never migrate or seed: apply migrations deliberately with `npm run db:migrate`.
set -euo pipefail
if [ "${VERCEL_ENV:-}" = "preview" ]; then
  npm run db:migrate
  if [ "${DEMO_MODE:-false}" = "true" ]; then npm run db:seed; fi
fi
exec npm run build
