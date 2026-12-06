#!/usr/bin/env bash
set -euo pipefail

DATABASE_NAME="\${1:?D1 database name is required}"
WRANGLER_CONFIG="\${2:?Wrangler config path is required}"

case "$WRANGLER_CONFIG:$DATABASE_NAME" in
  "wrangler.test.toml:barq-phase2-test-2026-11-20"|"wrangler.fallback.test.toml:barq-phase2-test-2026-11-20"|"wrangler.toml:siraj-db") ;;
  *) echo "Refusing Admin migration against an unapproved D1 target" >&2; exit 2 ;;
esac

run_d1() {
  npx --yes wrangler@4 d1 execute "$DATABASE_NAME" --remote --config "$WRANGLER_CONFIG" "$@"
}

run_d1 --command "CREATE TABLE IF NOT EXISTS admin_schema_migrations (migration_name TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)"

for migration in admin/migrations/*.sql; do
  [ -f "$migration" ] || continue
  name="$(basename "$migration")"
  applied="$(run_d1 --json --command "SELECT migration_name FROM admin_schema_migrations WHERE migration_name = '$name'")"
  if printf '%s' "$applied" | grep -Fq "$name"; then
    echo "Admin migration already applied: $name"
    continue
  fi

  echo "Applying Cloudflare D1 Admin migration: $name"
  temporary_file="$(mktemp)"
  trap 'rm -f "$temporary_file"' EXIT
  # D1 manages foreign-key enforcement; omit the standalone SQLite PRAGMA.
  sed '/^[[:space:]]*PRAGMA foreign_keys[[:space:]]*=/Id' "$migration" > "$temporary_file"
  run_d1 --file "$temporary_file"
  run_d1 --command "INSERT OR IGNORE INTO admin_schema_migrations (migration_name) VALUES ('$name')"
  rm -f "$temporary_file"
  trap - EXIT
done

verification="$(run_d1 --json --command "SELECT COUNT(*) AS applied FROM admin_schema_migrations")"
printf '%s\n' "$verification"
echo "Cloudflare D1 BARQ Admin migrations verified."
