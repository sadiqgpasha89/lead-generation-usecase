#!/usr/bin/env bash
# Vercel build step.
# - Preview deployments migrate their (preview-only) database and seed the labelled demo workspace.
# - Production builds never migrate or seed, unless the project is explicitly a public showcase
#   (DEMO_DEPLOYMENT=true and DEMO_MODE=true): then its own showcase database is migrated and seeded with fictional
#   data, and email is forced to the simulated adapter by the environment parser. A real production database must not
#   use these variables: apply its migrations deliberately with `npm run db:migrate`.
set -euo pipefail
seed_demo() {
  if [ "${DEMO_MODE:-false}" = "true" ]; then
    npm run db:seed
    # Opt in with DEMO_RESET_PASSWORDS=true, then remove the variable: it re-applies DEMO_PASSWORD to the demo logins.
    if [ "${DEMO_RESET_PASSWORDS:-false}" = "true" ]; then npm run db:reset-demo-passwords; fi
  fi
}
if [ "${VERCEL_ENV:-}" = "preview" ]; then
  npm run db:migrate
  seed_demo
elif [ "${VERCEL_ENV:-}" = "production" ] && [ "${DEMO_DEPLOYMENT:-false}" = "true" ] && [ -n "${DATABASE_URL:-}" ]; then
  npm run db:migrate
  seed_demo
fi
exec npm run build
