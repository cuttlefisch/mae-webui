#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-or-later
# El candidato de la batería de paridad: un demonio de MAE de usar y tirar, con la fijación sembrada
# como la KB parity-fixture, y delante el lector a través del servidor (desarrollo/lector-candidato.ts)
# con un token de lectura de esa KB. Escribe la URL del lector y espera; al pararlo (o si algo falla),
# lo borra todo.
#
#   desarrollo/candidato.sh <mae-daemon> <bundle de la fijación> <directorio de trabajo>
#
# Todo vive en <directorio de trabajo>/candidato-<pid>: la configuración, los datos, el socket y el
# certificado del demonio, y el token (0600). Un demonio de verdad de esta máquina no se toca: XDG_*
# apuntan ahí. El token no sale nunca por la salida ni en una línea de órdenes.
set -eu
bin=$(cd "$(dirname "$1")" && pwd)/$(basename "$1")
bundle=$2
trabajo=$3
raiz=$(cd "$(dirname "$0")/.." && pwd)
d="$trabajo/candidato-$$"
pid=
plector=
trap 'kill ${plector:-} ${pid:-} 2>/dev/null; rm -rf "$d"' EXIT INT TERM
umask 077
mkdir -p "$d/config/mae" "$d/data" "$d/run" "$d/tls"
export XDG_CONFIG_HOME="$d/config" XDG_DATA_HOME="$d/data" XDG_RUNTIME_DIR="$d/run"
openssl req -x509 -newkey ed25519 -nodes -days 1 -subj /CN=localhost \
  -addext subjectAltName=DNS:localhost,IP:127.0.0.1 \
  -keyout "$d/tls/key.pem" -out "$d/tls/cert.pem" 2>/dev/null
puerto=$((20000 + $$ % 20000))
cat >"$d/config/mae/daemon.toml" <<TOML
[collab]
enabled = true
bind = "127.0.0.1:$((puerto + 1))"
[collab.auth]
mode = "key"
[oauth]
enabled = true
bind = "127.0.0.1:$puerto"
canonical_resource_uri = "https://localhost:$puerto"
cert_path = "$d/tls/cert.pem"
key_path = "$d/tls/key.pem"
self_issued_tokens_enabled = true
site_enabled = true
site_locale = "en-US"
# La portada y el título de la fijación (site.yaml), de la configuración: nunca del contenido (MAE #1002).
[oauth.site_home]
"parity-fixture" = "1a000000-0000-4000-8000-000000000001"
[oauth.site_title]
"parity-fixture" = "Parity fixture"
TOML
# La fijación como un commit con etiqueta (lo que lee kb seed).
cp -r "$bundle" "$d/repo"
git -C "$d/repo" init -q
git -C "$d/repo" add -A
git -C "$d/repo" -c user.name=fixture -c user.email=fixture@example.invalid -c commit.gpgSign=false commit -qm fixture
git -C "$d/repo" -c tag.gpgSign=false tag v1
"$bin" identity >/dev/null
# El modo de claves pide una clave de cliente autorizada para arrancar collab: una de usar y tirar.
openssl genpkey -algorithm ed25519 -out "$d/cliente.pem" 2>/dev/null
pub=$(openssl pkey -in "$d/cliente.pem" -pubout -outform DER | tail -c 32 | base64 | tr -d "\n")
"$bin" authorize "mae-ed25519 $pub dev-client" >/dev/null
plan=$("$bin" kb seed --dry-run --git "$d/repo" --rev v1 --json | python3 -c 'import json,sys; print(json.load(sys.stdin)["plan_hash"])')
"$bin" kb seed --git "$d/repo" --rev v1 --kb-id parity-fixture --plan-hash "$plan" >/dev/null
lector=$(python3 -c 'import base64,os; print("SHA256:"+base64.b64encode(os.urandom(32)).decode().rstrip("="))')
"$bin" kb member add --kb-id parity-fixture --member "$lector" --role viewer >/dev/null
"$bin" token mint --sub "$lector" | tail -1 >"$d/token"
"$bin" >"$d/demonio.log" 2>&1 &
pid=$!
listo=no
for _ in $(seq 1 100); do
  if curl -s --cacert "$d/tls/cert.pem" -o /dev/null "https://localhost:$puerto/"; then listo=si; break; fi
  sleep 0.2
done
[ "$listo" = si ] || { echo "el demonio no arrancó; su registro:" >&2; tail -25 "$d/demonio.log" >&2; exit 1; }
NODE_EXTRA_CA_CERTS="$d/tls/cert.pem" node "$raiz/desarrollo/lector-candidato.ts" \
  --demonio "https://localhost:$puerto" --token "$d/token" --puerto $((puerto + 2)) &
plector=$!
sleep 1
echo "candidato: http://127.0.0.1:$((puerto + 2))/kb/parity-fixture"
wait "$plector"
