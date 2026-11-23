#!/usr/bin/env bash
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
STATE_DIR=/etc/asp-portal
CONFIG="${STATE_DIR}/config.env"
TLS="${STATE_DIR}/pg-tls"
initial_awx=""

fail() { printf 'Erreur : %s\n' "$*" >&2; exit 1; }
for cmd in docker openssl sha256sum; do
  command -v "$cmd" >/dev/null || fail "$cmd est requis"
done
[ "$(id -u)" -eq 0 ] || fail "Exécuter en root pour protéger les secrets et la clé PostgreSQL"
docker compose version >/dev/null || fail "Docker Compose est requis"
docker info >/dev/null || fail "Le moteur Docker ne répond pas : vérifier l'installation et le service Docker (voir README.md)"
[ -f "${DIR}/SHA256SUMS" ] || fail "SHA256SUMS absent"
(cd "$DIR" && sha256sum -c SHA256SUMS) || fail "Intégrité du package invalide"
umask 077
mkdir -p "$STATE_DIR"
chmod 700 "$STATE_DIR"

write_env() {
  local value="$2"
  value="${value//\\/\\\\}"
  value="${value//\"/\\\"}"
  value="${value//\$/\$\$}"
  printf '%s="%s"\n' "$1" "$value"
}

if [ ! -f "$CONFIG" ]; then
  if docker volume inspect asp-portal-prod_postgres-data >/dev/null 2>&1; then
    fail "Une base de production existe déjà mais sa configuration est absente : restaurer $CONFIG"
  fi
  [ -f "${DIR}/config.env" ] || fail "config.env absent du package"
  registry="" tag="" portal="" awx="" allowed_origins="" client=""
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
      PORTAL_URL) portal="$value" ;;
      AWX_BASE_URL) awx="$value" ;;
      AWX_ALLOWED_ORIGINS) allowed_origins="$value" ;;
      AWX_CLIENT_ID) client="$value" ;;
      *) fail "Variable non reconnue dans config.env : $key" ;;
    esac
  done < "${DIR}/config.env"
  [ -n "$registry" ] && [ -n "$client" ] && [ -n "$allowed_origins" ] \
    || fail "Renseigner toutes les valeurs de config.env"
  case "$registry" in *://*|*/|*' '*|'') fail "Registre Nexus invalide" ;; esac
  case "${registry%%/*}" in *.*|*:*|localhost) ;; *) fail "Préciser le nom DNS complet ou le port du registre Nexus" ;; esac
  case "$tag" in *[!A-Za-z0-9_.-]*|'') fail "Tag invalide" ;; esac
  case "$portal" in https://*) ;; *) fail "L'URL du portail doit être en HTTPS" ;; esac
  case "$awx" in https://*) ;; *) fail "L'URL Ascender doit être en HTTPS" ;; esac
  read -r -s -p "Secret client OAuth Ascender : " secret || fail "Secret client OAuth Ascender non fourni"
  printf '\n'
  [ -n "$secret" ] || fail "Secret client OAuth Ascender non fourni"
  config_tmp="$(mktemp "${STATE_DIR}/config.XXXXXXXX")"
  {
    write_env NEXUS_REGISTRY "$registry"
    write_env NEXUS_IMAGE_TAG "$tag"
    write_env ASP_STATE_DIR "$STATE_DIR"
    write_env PORTAL_URL "$portal"
    write_env AWX_BASE_URL "$awx"
    write_env AWX_ALLOWED_ORIGINS "$allowed_origins"
    write_env AWX_CLIENT_ID "$client"
    write_env AWX_CLIENT_SECRET "$secret"
    write_env DB_PASSWORD "$(openssl rand -hex 24)"
    write_env TOKEN_ENCRYPTION_KEY "$(openssl rand -base64 32)"
  } > "$config_tmp"
  chmod 600 "$config_tmp"
  mv "$config_tmp" "$CONFIG"
  initial_awx="$awx"
  unset secret
fi
[ -f "$CONFIG" ] || fail "Configuration absente"
chmod 600 "$CONFIG"
mkdir -p "$STATE_DIR/trusted-ca"
chmod 755 "$STATE_DIR/trusted-ca"

if [ ! -d "$TLS" ]; then
  mkdir "$TLS"
  openssl req -x509 -newkey rsa:3072 -nodes -sha256 -days 3650 \
    -subj '/CN=ASP PostgreSQL CA' -keyout "$TLS/ca.key" -out "$TLS/ca.crt"
  openssl req -new -newkey rsa:3072 -nodes -sha256 -subj '/CN=postgres' \
    -keyout "$TLS/server.key" -out "$TLS/server.csr"
  printf '%s\n' 'subjectAltName=DNS:postgres' 'extendedKeyUsage=serverAuth' > "$TLS/server.ext"
  openssl x509 -req -in "$TLS/server.csr" -CA "$TLS/ca.crt" -CAkey "$TLS/ca.key" \
    -CAcreateserial -out "$TLS/server.crt" -days 825 -sha256 -extfile "$TLS/server.ext"
  rm -f "$TLS/server.csr" "$TLS/server.ext" "$TLS/ca.srl"
  chmod 600 "$TLS/ca.key" "$TLS/server.key"
  chmod 644 "$TLS/ca.crt" "$TLS/server.crt"
  chown 70:70 "$TLS/server.key"
fi
for file in ca.key ca.crt server.key server.crt; do
  [ -f "$TLS/$file" ] || fail "Certificats incomplets : $TLS/$file absent ; intervention nécessaire"
done
openssl verify -CAfile "$TLS/ca.crt" -verify_hostname postgres "$TLS/server.crt" >/dev/null \
  || fail "Certificat PostgreSQL invalide"
openssl x509 -checkend 2592000 -noout -in "$TLS/server.crt" >/dev/null \
  || fail "Certificat PostgreSQL expiré ou expirant dans moins de 30 jours"

# Les variables ambiantes ne doivent pas remplacer la configuration persistée.
unset NEXUS_REGISTRY NEXUS_IMAGE_TAG ASP_STATE_DIR PORTAL_URL AWX_BASE_URL AWX_CLIENT_ID \
  AWX_CLIENT_SECRET AWX_ALLOWED_ORIGINS AWX_CONNECTOR_URL DB_PASSWORD TOKEN_ENCRYPTION_KEY HTTP_PORT CONNECTOR_ALLOWED_HOSTS \
  SMTP_HOST SMTP_PORT SMTP_SECURE SMTP_USER SMTP_PASSWORD ALERT_EMAIL_TO ALERT_EMAIL_FROM NODE_EXTRA_CA_CERTS
docker compose --env-file "$CONFIG" -f "$DIR/compose.yml" config --quiet
docker compose --env-file "$CONFIG" -f "$DIR/compose.yml" run -T --rm --no-deps --entrypoint node api \
  -e "if (typeof require('./src/awx').normalizeConnectorUrl !== 'function') process.exit(1)" \
  || fail "L'image API ne prend pas en charge l'URL du connecteur : publier et sélectionner la version correspondante"
docker compose --env-file "$CONFIG" -f "$DIR/compose.yml" up -d --wait postgres
docker compose --env-file "$CONFIG" -f "$DIR/compose.yml" run -T --rm --no-deps migrate
configured="$(docker compose --env-file "$CONFIG" -f "$DIR/compose.yml" run -T --rm --no-deps \
  --entrypoint psql migrate -Atqc \
  "SELECT count(*) FROM connectors WHERE kind = 'ascender' AND managed = true AND endpoint NOT IN ('', '—')")"
case "$configured" in
  1) ;;
  0)
    if [ -z "$initial_awx" ]; then
      read -r -p "URL HTTPS initiale de l'instance Ascender existante : " initial_awx \
        || fail "URL Ascender initiale non fournie"
    fi
    initial_awx="$(docker compose --env-file "$CONFIG" -f "$DIR/compose.yml" run -T --rm --no-deps \
      --entrypoint node api -e "console.log(require('./src/awx').normalizeConnectorUrl(process.argv[1]))" "$initial_awx")" \
      || fail "URL Ascender initiale invalide ou hors AWX_ALLOWED_ORIGINS"
    initialized="$(printf '%s\n' \
      "WITH changed AS (UPDATE connectors SET endpoint = :'url', endpoint_default = :'url' WHERE kind = 'ascender' AND managed = true AND endpoint IN ('', '—') RETURNING 1), revoked AS (DELETE FROM auth_sessions WHERE EXISTS (SELECT 1 FROM changed) RETURNING 1) SELECT count(*) FROM changed;" \
      | docker compose --env-file "$CONFIG" -f "$DIR/compose.yml" run -T --rm --no-deps \
        --entrypoint psql migrate -qAt -v ON_ERROR_STOP=1 -v "url=$initial_awx")"
    [ "$initialized" = 1 ] || fail "Initialisation du connecteur Ascender impossible"
    ;;
  *) fail "État du connecteur Ascender invalide : $configured" ;;
esac
docker compose --env-file "$CONFIG" -f "$DIR/compose.yml" up -d --wait
docker compose --env-file "$CONFIG" -f "$DIR/compose.yml" exec -T gateway \
  wget -qO- http://127.0.0.1:8080/api/system/health >/dev/null \
  || fail "La vérification de santé du portail a échoué"
docker compose --env-file "$CONFIG" -f "$DIR/compose.yml" exec -T gateway \
  wget -qO- http://127.0.0.1:8080/api/auth/config >/dev/null \
  || fail "La configuration Ascender du connecteur est invalide"
printf '%s\n' "Déploiement terminé. Configurer le proxy HTTPS vers le port local de la gateway."
