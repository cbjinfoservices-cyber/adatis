#!/usr/bin/env bash
set -euo pipefail

source_dir="$(cd "$(dirname "$0")" && pwd)"
dir="$(mktemp -d)"
trap 'rm -rf "$dir"' EXIT
mkdir -p "$dir/package/source/api" "$dir/bin"
cp "$source_dir/build-images.sh" "$dir/package/"
printf 'source\n' > "$dir/package/source/app"
(cd "$dir/package" && sha256sum build-images.sh source/app > SHA256SUMS)
cat > "$dir/package/config.env" <<'EOF'
NEXUS_REGISTRY=nexus.test:5000/asp
NEXUS_IMAGE_TAG=1.0.5
PORTAL_URL=
AWX_BASE_URL=
AWX_ALLOWED_ORIGINS=
AWX_CLIENT_ID=
EOF
cat > "$dir/bin/docker" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$TEST_DOCKER_LOG"
if [ "${TEST_FAIL_BUILD:-}" = 1 ] && [ "$1" = build ]; then exit 1; fi
EOF
chmod +x "$dir/bin/docker"
export PATH="$dir/bin:$PATH" TEST_DOCKER_LOG="$dir/docker.log"

bash "$dir/package/build-images.sh" > "$dir/output"
[ "$(grep -c '^build ' "$dir/docker.log")" -eq 4 ]
[ "$(grep -c '^push ' "$dir/docker.log")" -eq 4 ]
grep -Fxq 'push nexus.test:5000/asp/asp-api:1.0.5' "$dir/docker.log"
grep -Fxq 'push nexus.test:5000/asp/asp-web:1.0.5' "$dir/docker.log"

: > "$dir/docker.log"
if TEST_FAIL_BUILD=1 bash "$dir/package/build-images.sh" > "$dir/output" 2>&1; then
  echo "Échec de construction ignoré" >&2
  exit 1
fi
if grep -q '^push ' "$dir/docker.log"; then
  echo "Publication après échec de construction" >&2
  exit 1
fi

printf 'modifié\n' >> "$dir/package/source/app"
: > "$dir/docker.log"
if bash "$dir/package/build-images.sh" > "$dir/output" 2>&1; then
  echo "Source modifiée acceptée" >&2
  exit 1
fi
[ ! -s "$dir/docker.log" ]
echo "Construction, publication et intégrité : OK"
