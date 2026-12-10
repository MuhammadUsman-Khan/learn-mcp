#!/usr/bin/env bash
# Fails when the source crosses a boundary written in ARCHITECTURE.md, naming the
# rule, file and line. Run from anywhere: bash scripts/check-architecture.sh
#
# It is a text search, so it CANNOT catch:
#   - a name built at run time (env["HYPER" + "DRIVE"], `${"set_"}config`), or env
#     destructured under another name;
#   - an indirect route: an allowed file that re-exports the driver, the secret or
#     the raw binding to anyone who asks;
#   - whether SQL really filters by company, or whether row-level security is on;
#   - an id taken from tool input under a field name not listed in R7 (the test
#     over tools/list has the same limit);
#   - anything in db/, scripts/, evals/ and test/, which are not part of the Worker.
set -uo pipefail
cd "$(dirname "$0")/.." || exit 2

for folder in src widgets src/tenant; do
  [ -d "$folder" ] || { echo "check-architecture: folder '$folder' is missing" >&2; exit 2; }
done

failures=0

# check <rule> <what> <extended regex> <regex of allowed paths> <folder>...
check() {
  local rule=$1 what=$2 pattern=$3 allowed=$4 found status
  shift 4
  found=$(grep -rnE --include='*.ts' --include='*.tsx' --exclude-dir=generated -e "$pattern" "$@")
  status=$?
  # grep: 0 found, 1 nothing, anything else means the search itself failed.
  if [ "$status" -gt 1 ]; then
    echo "check-architecture: the search for $rule failed" >&2
    exit 2
  fi
  # Comment lines are talk, not code.
  while IFS= read -r line; do
    [ -n "$line" ] || continue
    [[ ${line%%:*} =~ $allowed ]] && continue
    [[ ${line#*:*:} =~ ^[[:space:]]*(//|/?\*) ]] && continue
    echo "FAIL $rule ($what): $line"
    failures=$((failures + 1))
  done <<<"$found"
}

check R1 "only src/db.ts imports the database driver" \
  "(from|import|require)[[:space:]]*\(?[[:space:]]*['\"](pg|pg/[^'\"]*|postgres|@neondatabase/[^'\"]*)['\"]" \
  '^src/db\.ts$' src widgets
check R2 "only src/db.ts opens a transaction or sets the tenant" \
  "set_config|app\.tenant_id|new (Client|Pool)\(|['\"\`](BEGIN|COMMIT|ROLLBACK)\b" \
  '^src/db\.ts$' src widgets
check R3 "only src/tenant reaches a Durable Object by name" \
  "USER_STATE|COMPANY_USAGE|getByName|idFromName|idFromString" \
  '^src/tenant/' src widgets
check R4a "only src/tenant spells a tenant key" \
  "['\"\`]org:\\\$|\[['\"]org['\"]," \
  '^src/(tenant/|db\.ts$)' src widgets
check R4b "only src/settings.ts uses the KV cache, wired in src/index.ts" \
  "\bCONFIG\b|\bkv\.(get|put|delete|list)" \
  '^src/(settings|index)\.ts$' src widgets
check R5 "only src/tenant reads a Hyperdrive binding" \
  "HYPERDRIVE" \
  '^src/tenant/' src widgets
check R6a "only src/auth.ts reads BETTER_AUTH_SECRET" \
  "BETTER_AUTH_SECRET" '^src/(auth\.ts|env\.d\.ts)$' src widgets
check R6b "only src/confirm.ts reads CONFIRMATION_KEY" \
  "CONFIRMATION_KEY" '^src/(confirm\.ts|env\.d\.ts)$' src widgets
check R7 "no schema takes a company or user id" \
  "\b(orgId|userId|org_id|user_id|companyId|company_id|organizationId|tenantId|tenant_id)['\"]?[[:space:]]*:[[:space:]]*z\." \
  '^src/(tenant/(keys|context)|identity)\.ts$' src widgets
check R8 "widgets import only src/shapes from the server" \
  "from ['\"](\.\./)+src/([^s]|s[^h]|sh[^a])" \
  '^$' widgets
check R9 "the Worker never imports scripts, tests or evals" \
  "from ['\"](\.\./)+(scripts|test|evals)/" \
  '^$' src widgets

if [ "$failures" -gt 0 ]; then
  echo "check-architecture: $failures violation(s). See ARCHITECTURE.md." >&2
  exit 1
fi
echo "check-architecture: all rules hold"
