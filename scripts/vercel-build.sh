#!/usr/bin/env bash
# Vercel build step.
# - Preview deployments migrate their (preview-only) database and seed the labelled demo workspace when DEMO_MODE=true.
# - A public demo production deployment (see PUBLIC_DEMO_ON_VERCEL_PRODUCTION in src/lib/env.ts, or DEMO_DEPLOYMENT=true)
#   migrates and seeds its database with fictional data and sets the demo logins' password for one-click sign-in.
#   Email is forced to the simulated adapter by the environment parser.
# - Any other production build never migrates or seeds: apply migrations deliberately with `npm run db:migrate`.
set -euo pipefail
if [ "${VERCEL_ENV:-}" = "preview" ]; then
  npm run db:migrate
  if [ "${DEMO_MODE:-false}" = "true" ]; then
    npm run db:seed
    # Opt in with DEMO_RESET_PASSWORDS=true, then remove the variable: it re-applies DEMO_PASSWORD to the demo logins.
    if [ "${DEMO_RESET_PASSWORDS:-false}" = "true" ]; then npm run db:reset-demo-passwords; fi
  fi
elif [ "${VERCEL_ENV:-}" = "production" ]; then
  mode="$(npx tsx scripts/deployment-mode.ts | tail -n 1)"
  echo "Deployment mode: ${mode}"
  if [ "${mode}" = "public-demo" ]; then
    npm run db:migrate
    npm run db:seed
    npm run db:reset-demo-passwords
  fi
fi
exec npm run build
