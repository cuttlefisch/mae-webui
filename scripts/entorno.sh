#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-or-later
# Entorno de desarrollo: mae-daemon compilado desde la fuente de MAE, en modo key con mTLS,
# con identidades desechables por editor y una KB nativa sintética. Solo en local: nunca en la
# plataforma, nunca en una KB cuya atribución importe.
#
#   scripts/entorno.sh construir   # compila mae-daemon en el commit fijado y arma su imagen
#   scripts/entorno.sh arrancar    # identidades, demonio (127.0.0.1) y KB sembrada
#   scripts/entorno.sh puente      # el puente WebSocket para el navegador, hasta Ctrl-C
#   scripts/entorno.sh estado      # contenedores y huellas
#   scripts/entorno.sh parar       # para el demonio; los datos quedan
#   scripts/entorno.sh borrar      # para el demonio y borra sus datos (la KB); las identidades quedan
#
# Variables:
#   MAE_FUENTE_URL          URL del repositorio de MAE (para construir). Sin
#                           credenciales dentro: git la guarda en .cache/mae-daemon/fuente/.git.
#   MAE_WEB_PUERTO_DEMONIO  puerto local del demonio (por omisión 9473)
#   MAE_WEB_PUERTO_PUENTE   puerto local del puente (por omisión 9474)
#   MAE_WEB_PUERTO          puerto del servidor de Vite, el único origen que admite el puente (5179)
#   MAE_DAEMON_MEMORIA      memoria del contenedor que compila (por omisión 6g)
#
# Hace falta Docker sin privilegios (rootless: el contenedor corre sin capacidades y escribe en un
# directorio del usuario) y Node 22.18 o más (las herramientas son TypeScript que Node ejecuta tal cual),
# con `npm ci` hecho. Cada copia de trabajo tiene su proyecto de compose, sus datos y sus identidades;
# a la vez solo puede haber un demonio en cada puerto.
set -eu

modo=${1:-}
raiz=$(cd "$(dirname "$0")/.." && pwd)
# shellcheck disable=SC1091  # MAE_COMMIT, RUST_IMAGE, BASE_IMAGE
. "$raiz/desarrollo/fijado.env"
huella8() { sha256sum | cut -c1-8; }
# La imagen lleva en la etiqueta el commit de MAE y una huella de lo que se le copia: si cambia la
# configuración del demonio, la imagen vieja ya no vale y hay que construir otra vez.
# sha256sum falla si falta un fichero (y set -e corta); la tubería de después no lo taparía.
sumas=$(cd "$raiz/desarrollo/demonio" && sha256sum Dockerfile arrancar.sh daemon.toml)
configuracion=$(printf '%s\n%s\n%s\n' "$sumas" "$BASE_IMAGE" "$RUST_IMAGE" | huella8)
MAE_WEB_IMAGEN_DEMONIO="mae-web-demonio:$(printf '%.12s' "$MAE_COMMIT")-$configuracion"
export MAE_WEB_IMAGEN_DEMONIO
imagen=$MAE_WEB_IMAGEN_DEMONIO
cache="$raiz/.cache/mae-daemon"
proyecto="mae-web-$(printf '%s' "$raiz" | huella8)"
compose() { docker compose -p "$proyecto" -f "$raiz/desarrollo/compose.yml" "$@"; }

case "$modo" in
construir)
    : "${MAE_FUENTE_URL:?falta MAE_FUENTE_URL: la URL del repositorio de MAE}"
    fuente="$cache/fuente"
    mkdir -p "$cache"
    if [ ! -d "$fuente/.git" ]; then
        git clone -q --filter=blob:none "$MAE_FUENTE_URL" "$fuente"
    fi
    git -C "$fuente" remote set-url origin "$MAE_FUENTE_URL"
    git -C "$fuente" fetch -q origin "$MAE_COMMIT" 2>/dev/null || git -C "$fuente" fetch -q origin
    git -C "$fuente" -c advice.detachedHead=false checkout -q --force "$MAE_COMMIT"
    git -C "$fuente" clean -q -fdx -e target
    commit=$(git -C "$fuente" rev-parse HEAD)
    if [ "$commit" != "$MAE_COMMIT" ]; then
        echo "la fuente está en $commit, no en el commit fijado $MAE_COMMIT" >&2
        exit 1
    fi
    echo "fuente: MAE en $commit"
    # Compilación en la imagen fijada, con memoria limitada (sin límite puede tumbar la máquina).
    docker run --rm \
        --memory "${MAE_DAEMON_MEMORIA:-6g}" --memory-swap "${MAE_DAEMON_MEMORIA:-6g}" \
        -v "$fuente:/mae:Z" -v mae-web-cargo:/usr/local/cargo/registry \
        -w /mae/daemon "$RUST_IMAGE" sh -c '
            set -eu
            apt-get update -qq >/dev/null
            apt-get install -y -qq --no-install-recommends clang make pkg-config git >/dev/null
            cargo build --release --locked'
    contexto="$cache/imagen"
    mkdir -p "$contexto"
    cp "$fuente/daemon/target/release/mae-daemon" "$contexto/mae-daemon"
    cp "$raiz/desarrollo/demonio/Dockerfile" "$raiz/desarrollo/demonio/arrancar.sh" \
        "$raiz/desarrollo/demonio/daemon.toml" "$contexto/"
    docker build -q --build-arg "BASE_IMAGE=$BASE_IMAGE" -t "$imagen" "$contexto" >/dev/null
    echo "imagen: $imagen ($(docker run --rm --entrypoint mae-daemon "$imagen" --version))"
    ;;
arrancar)
    if ! docker image inspect "$imagen" >/dev/null 2>&1; then
        echo "no está la imagen $imagen: primero scripts/entorno.sh construir" >&2
        exit 1
    fi
    node "$raiz/desarrollo/identidades.ts"
    if ! compose up -d --wait; then
        compose logs --tail 20 demonio >&2
        echo "el demonio no arrancó (mira su registro, arriba). Si el puerto está ocupado, otro" >&2
        echo "entorno lo usa: MAE_WEB_PUERTO_DEMONIO. Si una etiqueta ya existe, las identidades se" >&2
        echo "generaron otra vez y los datos son de las de antes: scripts/entorno.sh borrar" >&2
        exit 1
    fi
    node "$raiz/desarrollo/semilla.ts"
    ;;
puente)
    exec node "$raiz/desarrollo/arrancar-puente.ts"
    ;;
estado)
    compose ps
    MAE_WEB_RAIZ=$raiz node -e 'import(process.env.MAE_WEB_RAIZ + "/desarrollo/entorno.ts").then((e) => {
        console.log("demonio", e.huellaDemonio());
        for (const ed of e.EDITORES) console.log(ed, e.huellaEditor(ed));
    })'
    ;;
parar)
    compose down
    ;;
borrar)
    compose down -v
    ;;
*)
    echo "uso: $0 construir|arrancar|puente|estado|parar|borrar" >&2
    exit 2
    ;;
esac
