#!/bin/sh
set -eu

dir="$(mktemp -d)"
trap 'rm -rf "$dir"' EXIT HUP INT TERM
export TEST_MIGRATE_DIR="$dir"

cat > "$dir/psql" <<'EOF'
#!/bin/sh
case "$*" in
  *'SELECT 1'*)
    echo probe >> "$TEST_MIGRATE_DIR/calls"
    if [ "${TEST_ALWAYS_UNAVAILABLE:-}" = 1 ]; then
      exit 1
    elif [ ! -f "$TEST_MIGRATE_DIR/ready" ]; then
      touch "$TEST_MIGRATE_DIR/ready"
      exit 1
    fi
    ;;
  *'CREATE TABLE IF NOT EXISTS schema_migrations'*)
    echo create >> "$TEST_MIGRATE_DIR/calls"
    ;;
esac
EOF
cat > "$dir/sleep" <<'EOF'
#!/bin/sh
exit 0
EOF
chmod +x "$dir/psql" "$dir/sleep"

PATH="$dir:$PATH" PGUSER=test PGHOST=postgres PGPORT=5432 PGDATABASE=test \
  sh "$(dirname "$0")/migrate.sh"

expected="$(printf 'probe\nprobe\ncreate')"
actual="$(cat "$dir/calls")"
[ "$actual" = "$expected" ] || {
  printf 'Ordre inattendu des appels psql :\n%s\n' "$actual" >&2
  exit 1
}
echo "Attente PostgreSQL avant création de la table : OK"

: > "$dir/calls"
if PATH="$dir:$PATH" PGUSER=test PGHOST=postgres PGPORT=5432 PGDATABASE=test \
  TEST_ALWAYS_UNAVAILABLE=1 sh "$(dirname "$0")/migrate.sh"; then
  echo "La migration aurait dû échouer quand PostgreSQL reste indisponible" >&2
  exit 1
fi
[ "$(grep -c '^probe$' "$dir/calls")" -eq 40 ] || {
  echo "Nombre de tentatives inattendu" >&2
  exit 1
}
if grep -q '^create$' "$dir/calls"; then
  echo "Table créée malgré l'indisponibilité de PostgreSQL" >&2
  exit 1
fi
echo "Échec explicite si PostgreSQL reste indisponible : OK"
