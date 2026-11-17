#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-or-later
# Construye mae-crypto (WASM) desde la fuente de MAE, en la versión fijada en
# vendor/mae-crypto/fijado.env, y lo compara byte a byte con lo que el repositorio lleva en
# vendor/mae-crypto/. Es scripts/construir-mae-org.sh para otro paquete de MAE, con la misma forma.
#
#   scripts/construir-mae-crypto.sh comprobar    # construye y compara; sale con 1 si algo difiere
#   scripts/construir-mae-crypto.sh actualizar   # construye y copia el resultado en vendor/mae-crypto/
#   scripts/construir-mae-crypto.sh ficheros     # solo mira que en vendor/mae-crypto/ no sobre nada
#
# Por qué así:
# - El WASM va en el repositorio para que el editor, el lector y las pruebas no necesiten compilar
#   Rust. Que esos bytes salen de la etiqueta fijada se comprueba aquí, construyéndolos otra vez.
# - La compilación es reproducible para un rustc dado (ADR-112 de MAE): se fija la imagen oficial de
#   Rust por digest, y la huella tiene que coincidir con la fijada, que es la canónica del mensaje de
#   la etiqueta (ver vendor/mae-crypto/PROCEDENCIA.org).
# - Se comprueba que la etiqueta apunta al commit fijado: una etiqueta movida no pasa.
#
# La fuente se clona de MAE_FUENTE_URL, el repositorio de MAE, sin credenciales. La compilación
# corre con un entorno vacío salvo lo imprescindible: el código de las dependencias (build.rs) no ve
# las variables de quien lo lanza.
#
# Fuera de la integración continua, la compilación corre en un contenedor de la imagen fijada, con
# memoria limitada (una compilación sin límite puede tumbar la máquina). Dentro de la integración
# continua el trabajo ya corre en esa imagen (MAE_CRYPTO_EN_CONTENEDOR=1).
#
# Variables:
#   MAE_FUENTE_URL            URL del repositorio de MAE (obligatoria)
#   MAE_CRYPTO_CACHE          directorio de trabajo (por omisión .cache/mae-crypto en la raíz)
#   MAE_CRYPTO_EN_CONTENEDOR  1 si ya se corre dentro de la imagen fijada
#   MAE_CRYPTO_MEMORIA        límite de memoria del contenedor (por omisión 6g)
set -eu

modo=${1:-comprobar}
case "$modo" in
    comprobar|actualizar|ficheros) ;;
    *) echo "uso: $0 comprobar|actualizar|ficheros" >&2; exit 2 ;;
esac

raiz=$(cd "$(dirname "$0")/.." && pwd)
vendor="$raiz/vendor/mae-crypto"
# Define ETIQUETA, COMMIT, RUSTC, IMAGEN, WASM_BYTES y WASM_SHA256.
# shellcheck disable=SC1091
. "$vendor/fijado.env"

# En vendor/mae-crypto/ no hay nada más que esto: un fichero que no sale de la etiqueta (ni es de este
# repositorio) no pasa. Se mira antes de compilar.
esperados="mae_crypto_wasm.wasm mae-crypto.mjs mae-crypto.d.ts LICENSE-mae-crypto COPYING-GPL-3.0 fijado.env PROCEDENCIA.org"
for f in "$vendor"/* "$vendor"/.[!.]*; do
    [ -e "$f" ] || continue
    case " $esperados " in
        *" $(basename "$f") "*) ;;
        *) echo "SOBRA: vendor/mae-crypto/$(basename "$f") no es ninguno de los ficheros esperados" >&2
           [ "$modo" != actualizar ] && exit 1 ;;
    esac
done
if [ "$modo" = ficheros ]; then
    echo "vendor/mae-crypto/: solo los ficheros esperados"
    exit 0
fi

: "${MAE_FUENTE_URL:?falta MAE_FUENTE_URL: la URL del repositorio de MAE}"
cache=${MAE_CRYPTO_CACHE:-$raiz/.cache/mae-crypto}
fuente="$cache/fuente-$ETIQUETA"

huella() { sha256sum "$1" | cut -d' ' -f1; }

# 1. El código, en la etiqueta fijada.
rm -rf "$fuente"
mkdir -p "$cache"
git -c advice.detachedHead=false clone -q --depth 1 --branch "$ETIQUETA" "$MAE_FUENTE_URL" "$fuente"
commit=$(git -C "$fuente" rev-parse HEAD)
# shellcheck disable=SC2153  # COMMIT viene de fijado.env
if [ "$commit" != "$COMMIT" ]; then
    echo "la etiqueta $ETIQUETA apunta a $commit, no al commit fijado $COMMIT" >&2
    exit 1
fi
echo "fuente: $ETIQUETA en $commit"

# 2. La compilación, con la toolchain fijada. Las comillas simples son a propósito: la orden se
# evalúa dentro del contenedor; solo RUSTC se sustituye aquí. Es lo que corre `make crypto-wasm` en
# MAE (CARGO=cargo scripts/crypto-wasm.sh build), sin make, que la imagen no trae.
# shellcheck disable=SC2016
compilar='set -eu
v=$(rustc --version | cut -d" " -f2)
[ "$v" = "'"$RUSTC"'" ] || { echo "rustc $v, no el fijado '"$RUSTC"'" >&2; exit 1; }
rustup target add wasm32-unknown-unknown >/dev/null
CARGO=cargo sh scripts/crypto-wasm.sh build'
if [ "${MAE_CRYPTO_EN_CONTENEDOR:-0}" = 1 ]; then
    # Entorno vacío: ninguna variable de quien lo lanza (la CI, por ejemplo) llega a cargo ni a los
    # build.rs de las dependencias. CARGO_HOME se conserva: la reasignación de rutas depende de él.
    set -- PATH="$PATH" HOME="${HOME:-/root}"
    [ -n "${CARGO_HOME:-}" ] && set -- "$@" CARGO_HOME="$CARGO_HOME"
    [ -n "${RUSTUP_HOME:-}" ] && set -- "$@" RUSTUP_HOME="$RUSTUP_HOME"
    (cd "$fuente" && env -i "$@" sh -c "$compilar")
else
    # Como root dentro del contenedor (Docker sin privilegios: ese root es el usuario de la máquina).
    docker run --rm \
        --memory "${MAE_CRYPTO_MEMORIA:-6g}" --memory-swap "${MAE_CRYPTO_MEMORIA:-6g}" \
        -v "$fuente:/mae:Z" -v mae-web-cargo:/usr/local/cargo/registry \
        -w /mae "$IMAGEN" sh -c "$compilar"
fi

wasm="$fuente/target/wasm32-unknown-unknown/wasm/mae_crypto_wasm.wasm"
bytes=$(wc -c <"$wasm" | tr -d ' ')
sha=$(huella "$wasm")
echo "construido: $bytes bytes, sha256 $sha"
if [ "$sha" != "$WASM_SHA256" ] || [ "$bytes" != "$WASM_BYTES" ]; then
    echo "no coincide con la huella fijada ($WASM_BYTES bytes, sha256 $WASM_SHA256)" >&2
    exit 1
fi

# 3. Lo que va en vendor/: el módulo, su cargador, sus tipos y su licencia, tal cual.
set -- \
    "$wasm" mae_crypto_wasm.wasm \
    "$fuente/shared/crypto-wasm/js/mae-crypto.mjs" mae-crypto.mjs \
    "$fuente/shared/crypto-wasm/js/mae-crypto.d.ts" mae-crypto.d.ts \
    "$fuente/LICENSE" LICENSE-mae-crypto
fallos=0
while [ $# -gt 0 ]; do
    origen=$1 nombre=$2
    shift 2
    if [ "$modo" = actualizar ]; then
        cp "$origen" "$vendor/$nombre"
        chmod 644 "$vendor/$nombre"
        echo "copiado: $nombre ($(huella "$vendor/$nombre"))"
    elif cmp -s "$origen" "$vendor/$nombre"; then
        echo "igual: $nombre ($(huella "$origen"))"
    else
        echo "DIFIERE: $nombre: vendor/mae-crypto/$nombre no es lo que da $ETIQUETA" >&2
        fallos=1
    fi
done
exit "$fallos"
