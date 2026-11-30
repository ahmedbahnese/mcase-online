#!/bin/bash
set -e
pnpm install --frozen-lockfile
# M8 (audit 2026-11-30): the package is @workspace/db (not "db"), and
# `drizzle-kit push` can DROP/ALTER live tables — it only runs when the
# operator explicitly opts in with BSCH_AUTO_PUSH=1. Never run it blindly
# after a merge on a shared/production database.
if [ "${BSCH_AUTO_PUSH:-0}" = "1" ]; then
  pnpm --filter @workspace/db push
else
  echo "Skipping drizzle-kit push (set BSCH_AUTO_PUSH=1 to run it explicitly)."
fi
