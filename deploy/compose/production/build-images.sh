#!/usr/bin/env bash
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
fail() { printf 'Erreur : %s\n' "$*" >&2; exit 1; }

for cmd in docker sha256sum; do
  command -v "$cmd" >/dev/null || fail "$cmd est requis"
done
[ -f "$DIR/SHA256SUMS" ] || fail "SHA256SUMS absent"
(cd "$DIR" && sha256sum -c SHA256SUMS) || fail "Intégrité du package invalide"
[ -f "$DIR/config.env" ] || fail "config.env absent"

registry="" tag=""
declare -A seen=()
while IFS= read -r line || [ -n "$line" ]; do
  line="${line%$'\r'}"
  case "$line" in ''|'#'*) continue ;; esac
  [[ "$line" =~ ^([A-Z_][A-Z0-9_]*)=(.*)$ ]] || fail "Ligne invalide dans config.env"
  key="${BASH_REMATCH[1]}"
  value="${BASH_REMATCH[2]}"
  [ -z "${seen[$key]+x}" ] || fail "$key apparaît plusieurs fois dans config.env"
  seen[$key]=1
  case "$key" in
    NEXUS_REGISTRY) registry="$value" ;;
    NEXUS_IMAGE_TAG) tag="$value" ;;
    PORTAL_URL|AWX_BASE_URL|AWX_ALLOWED_ORIGINS|AWX_CLIENT_ID) ;;
    *) fail "Variable non reconnue dans config.env : $key" ;;
  esac
done < "$DIR/config.env"
case "$registry" in *://*|*/|*' '*|'') fail "Registre Nexus invalide" ;; esac
case "${registry%%/*}" in *.*|*:*|localhost) ;; *) fail "Préciser le nom DNS complet ou le port du registre Nexus" ;; esac
case "$tag" in *[!A-Za-z0-9_.-]*|'') fail "Tag invalide" ;; esac
docker info >/dev/null || fail "Le moteur Docker ne répond pas"

cd "$DIR/source"
docker build -f deploy/package/postgres.Dockerfile -t "$registry/asp-postgres:$tag" .
docker build -t "$registry/asp-api:$tag" ./api
docker build -f Dockerfile -t "$registry/asp-web:$tag" .
docker build -f deploy/compose/Dockerfile.gateway -t "$registry/asp-gateway:$tag" .
for image in asp-postgres asp-api asp-web asp-gateway; do
  docker push "$registry/$image:$tag"
done
printf 'Images publiées sur %s avec le tag %s\n' "$registry" "$tag"
