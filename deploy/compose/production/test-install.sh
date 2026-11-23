#!/usr/bin/env bash
set -euo pipefail

source_dir="$(cd "$(dirname "$0")" && pwd)"
dir="$(mktemp -d)"
trap 'rm -rf "$dir"' EXIT
export TEST_INSTALL_DIR="$dir"
mkdir -p "$dir/package" "$dir/bin"
sed "s|^STATE_DIR=/etc/asp-portal$|STATE_DIR=$dir/state|" \
  "$source_dir/install.sh" > "$dir/package/install.sh"
(cd "$dir/package" && sha256sum install.sh > SHA256SUMS)

cat > "$dir/bin/id" <<'EOF'
#!/bin/sh
echo 0
EOF
cat > "$dir/bin/chown" <<'EOF'
#!/bin/sh
exit 0
EOF
cat > "$dir/bin/docker" <<'EOF'
#!/bin/sh
if [ "$1" = volume ] && [ "$2" = inspect ]; then
  exit 1
fi
case "$*" in
  *'--entrypoint psql migrate -Atqc'*) echo "${TEST_CONNECTOR_CONFIGURED:-1}" ;;
  *'--entrypoint psql migrate -qAt'*)
    cat > "$TEST_INSTALL_DIR/bootstrap.sql"
    printf '%s\n' "$*" > "$TEST_INSTALL_DIR/bootstrap.args"
    echo 1
    ;;
  *'--entrypoint node api -e console.log'*) echo 'https://awx.test' ;;
esac
exit 0
EOF
cat > "$dir/bin/openssl" <<'EOF'
#!/bin/sh
case "$1" in
  rand) echo 'generated-test-value' ;;
  req|x509)
    while [ "$#" -gt 0 ]; do
      case "$1" in
        -out|-keyout) shift; printf 'test\n' > "$1" ;;
      esac
      shift
    done
    ;;
  verify) exit 0 ;;
  *) exit 1 ;;
esac
EOF
chmod +x "$dir/bin/"*
export PATH="$dir/bin:$PATH"

cat > "$dir/package/config.env" <<'EOF'
NEXUS_REGISTRY=
NEXUS_IMAGE_TAG=1.0.1
PORTAL_URL=https://portal.test
AWX_BASE_URL=https://awx.test
AWX_ALLOWED_ORIGINS=https://awx.test
AWX_CLIENT_ID=client
EOF
if printf 'secret\n' | bash "$dir/package/install.sh" > "$dir/output" 2>&1; then
  echo "Registre manquant accepté" >&2
  exit 1
fi
grep -q 'Renseigner toutes les valeurs' "$dir/output"
[ ! -f "$dir/state/config.env" ]

cat > "$dir/package/config.env" <<'EOF'
NEXUS_REGISTRY=nexus.test:5000/asp
NEXUS_IMAGE_TAG=1.0.1
PORTAL_URL=https://portal.test
AWX_BASE_URL=https://awx.test
AWX_ALLOWED_ORIGINS=https://awx.test
AWX_CLIENT_ID=client
EOF
printf '%s\n' 'secret$test' | TEST_CONNECTOR_CONFIGURED=0 bash "$dir/package/install.sh" > "$dir/output" 2>&1
grep -Fxq 'NEXUS_REGISTRY="nexus.test:5000/asp"' "$dir/state/config.env"
grep -Fxq 'AWX_CLIENT_SECRET="secret$$test"' "$dir/state/config.env"
grep -q 'DELETE FROM auth_sessions' "$dir/bootstrap.sql"
grep -Fq 'url=https://awx.test' "$dir/bootstrap.args"
if grep -q 'secret\$test' "$dir/output"; then
  echo "Secret affiché dans les journaux" >&2
  exit 1
fi

printf 'NEXUS_REGISTRY=incorrect\n' > "$dir/package/config.env"
bash "$dir/package/install.sh" </dev/null > "$dir/output" 2>&1
grep -Fxq 'NEXUS_REGISTRY="nexus.test:5000/asp"' "$dir/state/config.env"
printf '%s\n' 'https://awx.test' | TEST_CONNECTOR_CONFIGURED=0 \
  bash "$dir/package/install.sh" > "$dir/output" 2>&1
grep -Fq 'url=https://awx.test' "$dir/bootstrap.args"
echo "Configuration initiale, secret et réutilisation : OK"
