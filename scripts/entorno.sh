#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-or-later
# Entorno de desarrollo: mae-daemon compilado desde la fuente de MAE, en modo key con mTLS,
# con identidades desechables por editor y una KB nativa sintética. Solo en local: nunca en la
# plataforma, nunca en una KB cuya atribución importe.
#
# El demonio lleva también el transporte C (MAE 0.14.151): /ws/ticket y /ws en su escucha HTTPS, en
# 127.0.0.1:9475, con un certificado autofirmado del entorno (.cache/entorno/tls-ws/, lo genera
# desarrollo/identidades.ts) que los clientes fijan, y los orígenes del servidor de Vite
# (http://127.0.0.1:PUERTO y http://localhost:PUERTO), los de MAE_WEB_PUERTO al arrancar. Solo admite
# tokens del propio demonio, con la huella de una identidad del entorno como principal.
#
#   scripts/entorno.sh construir   # compila mae-daemon en el commit fijado y arma su imagen
#   scripts/entorno.sh arrancar    # identidades, demonio (127.0.0.1) y KB sembrada
#   scripts/entorno.sh demo        # todo con una orden: arrancar, y después servicios
#   scripts/entorno.sh servicios   # el servidor de Vite y el almacén de lectura contra el demonio
#                                  # que haya (el del entorno, o el de `pruebas`), hasta Ctrl-C;
#                                  # cuando los dos están listos, dice qué abrir. Si uno se cae, para
#                                  # el otro y sale con 1. Las páginas del editor van al demonio por
#                                  # C, por el mismo Vite (desarrollo/pasarela-c.ts, que da los tokens
#                                  # con el contenedor del demonio)
#   (umask 077; scripts/entorno.sh token IDENTIDAD [TTL] > fichero)
#                                  # un token del demonio en marcha para esa identidad (editor-a,
#                                  # editor-b, editor-c o lector), 15 min si no se dice (TTL: 900, 15m,
#                                  # 1h…; 24 h como mucho), para /ws/ticket. Es un secreto: solo a una
#                                  # tubería o a un fichero, nunca a la terminal. El fichero lo crea la
#                                  # redirección con la umask de quien la escribe: con la umask 077 de
#                                  # la subshell, nace 0600 (sin ella, con la habitual 022, sería 0644).
#                                  # Uno que ya existe conserva sus permisos: mejor uno nuevo
#   scripts/entorno.sh estado      # contenedores y huellas
#   scripts/entorno.sh parar       # para el demonio; los datos quedan
#   scripts/entorno.sh borrar      # para el demonio y borra sus datos (la KB); las identidades quedan
#   scripts/entorno.sh authentik   # el authentik de desarrollo (OIDC, ADR-0005): secretos en
#                                  # .cache/authentik, base, servidor y trabajador, y su configuración
#                                  # (desarrollo/authentik/mae-web.yaml, usuarios usuario1, usuario2 y usuario3). Con
#                                  # MAE_WEB_OIDC=1, arrancar, demo, servicios y pruebas usan sus tokens
#   scripts/entorno.sh authentik-parar | authentik-borrar
#   scripts/entorno.sh pruebas ORDEN [ARGS…]
#                                  # ORDEN contra un demonio de usar y tirar (datos en memoria, un
#                                  # puerto libre, KB sembrada), que se quita al terminar, falle o no:
#                                  # cada ejecución de las pruebas empieza de cero
#
# Variables:
#   MAE_FUENTE_URL          URL del repositorio de MAE (para construir). Sin
#                           credenciales dentro: git la guarda en .cache/mae-daemon/fuente/.git.
#   MAE_WEB_PUERTO_DEMONIO  puerto local del demonio (por omisión 9473)
#   MAE_WEB_SEMILLA         la siembra que usa `pruebas` (por omisión desarrollo/semilla.ts de esta
#                           copia; los mutantes ponen la del árbol sin mutar, salvo los de la siembra)
#   MAE_WEB_PUERTO_WS       puerto local del escucha HTTPS del demonio, el de /ws (por omisión 9475)
#   MAE_WEB_PUERTO          puerto del servidor de Vite (5179), el de los orígenes que admite /ws (los
#                           fija el arranque del demonio)
#   MAE_WEB_DIR_LECTOR      dónde deja el almacén de lectura sus páginas (.cache/lector/demo-<puerto>)
#   MAE_DAEMON_MEMORIA      memoria del contenedor que compila (por omisión 6g)
#   MAE_WEB_OIDC            1: el demonio admite los tokens del authentik de desarrollo (los del
#                           servidor, desarrollo/bff.ts, y los de las pruebas del contrato del demonio;
#                           hace falta `scripts/entorno.sh authentik` antes)
#   MAE_WEB_PUERTO_AUTHENTIK  puerto local del authentik de desarrollo (por omisión 9476)
#   MAE_WEB_PUERTOS_PRUEBAS "COLABORACION WS": los puertos del demonio de `pruebas` (si no, al azar)
#   MAE_WEB_SIEMBRA_REPO    con MAE_WEB_SIEMBRA_ORG=1, el repositorio git de org que se siembra (su
#                           HEAD) en vez de los vectores de org-literal-v1; sin la vuelta del final
#   MAE_WEB_SIEMBRA_KB      el identificador de la KB sembrada (por omisión org-literal)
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
# Los orígenes del navegador que admite /ws: los del servidor de Vite. Van al contenedor
# (desarrollo/compose.yml) y su arranque los escribe en la configuración.
puerto_origen=${MAE_WEB_PUERTO:-5179}
case "$puerto_origen" in
    '' | *[!0-9]*) echo "MAE_WEB_PUERTO no es un puerto: $puerto_origen" >&2; exit 2 ;;
esac
MAE_WEB_ORIGENES_WS="http://127.0.0.1:$puerto_origen http://localhost:$puerto_origen"
export MAE_WEB_ORIGENES_WS
cache="$raiz/.cache/mae-daemon"
proyecto="mae-web-$(printf '%s' "$raiz" | huella8)"
# El authentik de desarrollo (OIDC, ADR-0005): otro proyecto de compose, con su red para el JWKS.
MAE_WEB_RED_AUTHENTIK="$proyecto-authentik-jwks"
export MAE_WEB_RED_AUTHENTIK
compose_authentik() {
    docker compose -p "$proyecto-authentik" -f "$raiz/desarrollo/compose.authentik.yml" "$@"
}
# Con MAE_WEB_OIDC=1, el demonio (el del entorno y el de las pruebas) admite además los tokens del
# authentik de desarrollo (desarrollo/compose.oidc.yml, que monta .cache/entorno/daemon-oidc-*.toml en
# vez de la configuración de la imagen y une el demonio a la red del JWKS). Sin ella, como siempre.
oidc=()
if [ "${MAE_WEB_OIDC:-}" = 1 ]; then
    oidc=(-f "$raiz/desarrollo/compose.oidc.yml")
    puerto_authentik=${MAE_WEB_PUERTO_AUTHENTIK:-9476}
    case "$puerto_authentik" in
        '' | *[!0-9]* | 0*) echo "MAE_WEB_PUERTO_AUTHENTIK no es un puerto: $puerto_authentik" >&2; exit 2 ;;
    esac
    # La configuración del demonio con OIDC: la de la imagen (desarrollo/demonio/daemon.toml, la misma
    # que da la etiqueta de la imagen) y, al final (en su sección [oauth], la última), lo que lo une al
    # authentik de desarrollo (desarrollo/authentik.ts, configuracionDemonio, cada clave con su porqué):
    # el JWKS y el emisor, la puerta de grupo, la vinculación de identidad y /ws con un token del
    # proveedor vinculado. Una para el demonio de desarrollo y otra para el de las pruebas, que solo
    # cambia en el tope de una sesión de /ws con un token del proveedor (75 s en vez de 900).
    modo_oidc=arrancar
    [ "$modo" != pruebas ] || modo_oidc=pruebas
    MAE_WEB_CONFIG_OIDC="$raiz/.cache/entorno/daemon-oidc-$modo_oidc.toml"
    export MAE_WEB_CONFIG_OIDC
    mkdir -p -m 700 "$raiz/.cache/entorno"
    if [ "$(tail -c 1 "$raiz/desarrollo/demonio/daemon.toml" | od -An -c | tr -d ' ')" != '\n' ]; then
        echo "desarrollo/demonio/daemon.toml no acaba en salto de línea" >&2
        exit 1
    fi
    if [ "$(grep -c '^\[' "$raiz/desarrollo/demonio/daemon.toml")" != 3 ] ||
        [ "$(grep '^\[' "$raiz/desarrollo/demonio/daemon.toml" | tail -n 1)" != '[oauth]' ]; then
        echo "desarrollo/demonio/daemon.toml ya no acaba en [oauth]: revisa la configuración con OIDC" >&2
        exit 1
    fi
    {
        cat "$raiz/desarrollo/demonio/daemon.toml"
        node "$raiz/desarrollo/authentik.ts" demonio "$puerto_authentik" "$modo_oidc"
    } > "$MAE_WEB_CONFIG_OIDC.nuevo"
    mv "$MAE_WEB_CONFIG_OIDC.nuevo" "$MAE_WEB_CONFIG_OIDC"
    # A Vite no se le pone nada: el editor no tiene OIDC propio (src/editor/identidad.ts); entra por el
    # servidor (desarrollo/bff.ts), que es el cliente OIDC.
fi
compose() { docker compose -p "$proyecto" -f "$raiz/desarrollo/compose.yml" "${oidc[@]}" "$@"; }
# Que el authentik de desarrollo esté en marcha (con MAE_WEB_OIDC=1, el demonio lo necesita: su red y
# su JWKS).
exigir_authentik() {
    if [ -z "$(compose_authentik ps -q servidor 2>/dev/null)" ]; then
        echo "con MAE_WEB_OIDC=1 hace falta el authentik de desarrollo: scripts/entorno.sh authentik" >&2
        exit 1
    fi
}

case "$modo" in
construir)
    # La etiqueta es la huella de todo lo que entra en la imagen (el commit de MAE, compilado con
    # --locked; su Dockerfile, arrancar.sh y daemon.toml; las imágenes base fijadas): si ya está, es la
    # que saldría de compilar otra vez. Cada copia de trabajo nueva (las de las puertas) recompilaba el
    # demonio entero, ~5 min por puerta. MAE_WEB_RECONSTRUIR=1 la construye de todos modos.
    if [ "${MAE_WEB_RECONSTRUIR:-}" != 1 ] && docker image inspect "$imagen" >/dev/null 2>&1; then
        echo "imagen: $imagen (ya construida; la etiqueta lleva el commit de MAE y la huella de su configuración)"
        exit 0
    fi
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
    [ "${MAE_WEB_OIDC:-}" != 1 ] || exigir_authentik
    # El cerrojo, en el directorio del entorno (así lo sigue en las copias de los mutantes, que lo
    # enlazan); el directorio, cerrado (0700) si lo crea esto.
    dir_entorno="${MAE_WEB_DIR_ENTORNO:-$raiz/.cache/entorno}"
    mkdir -p "$(dirname "$dir_entorno")"
    mkdir -p -m 700 "$dir_entorno"
    flock "$dir_entorno/identidades.cerrojo" node "$raiz/desarrollo/identidades.ts"
    if ! compose up -d --wait; then
        compose logs --tail 20 demonio >&2
        echo "el demonio no arrancó (mira su registro, arriba). Si el puerto está ocupado, otro" >&2
        echo "entorno lo usa: MAE_WEB_PUERTO_DEMONIO. Si una etiqueta ya existe, las identidades se" >&2
        echo "generaron otra vez y los datos son de las de antes: scripts/entorno.sh borrar" >&2
        exit 1
    fi
    # El escucha HTTPS se abre después que el de colaboración: hasta que contesta, no está listo.
    if ! node "$raiz/desarrollo/ws.ts" esperar; then
        compose logs --tail 20 demonio >&2
        echo "el escucha WebSocket del demonio no contestó (mira su registro, arriba). Si el" >&2
        echo "puerto está ocupado: MAE_WEB_PUERTO_WS" >&2
        exit 1
    fi
    node "$raiz/desarrollo/semilla.ts"
    ;;
demo)
    "$raiz/scripts/entorno.sh" arrancar
    exec "$raiz/scripts/entorno.sh" servicios
    ;;
servicios)
    puerto_vite="${MAE_WEB_PUERTO:-5179}"
    # Uno por puerto de Vite: dos demos a la vez (en otros puertos) no comparten almacén ni estado.
    dir_lector="${MAE_WEB_DIR_LECTOR:-$raiz/.cache/lector/demo-$puerto_vite}"
    export MAE_WEB_PUERTO="$puerto_vite"
    export MAE_WEB_DIR_LECTOR="$dir_lector"
    # Los tokens de C que da el servidor de Vite (desarrollo/pasarela-c.ts) salen del contenedor del
    # demonio: el de `pruebas` ya lo dice; si no, el del entorno.
    if [ -z "${MAE_WEB_CONTENEDOR_DEMONIO:-}" ]; then
        MAE_WEB_CONTENEDOR_DEMONIO=$(compose ps -q demonio)
        if [ -z "$MAE_WEB_CONTENEDOR_DEMONIO" ]; then
            echo "aviso: el demonio no está en marcha (scripts/entorno.sh arrancar): sin él, Vite no" >&2
            echo "puede dar tokens de C, y el editor no conecta" >&2
        fi
        export MAE_WEB_CONTENEDOR_DEMONIO
    fi
    hijos=""
    # Al salir (al acabar, con Ctrl-C, TERM o HUP; un KILL no se puede atender) se paran los dos y se
    # espera a que acaben: no queda nada escuchando.
    # Con Ctrl-C, el SIGINT llega a todo el grupo, pero Vite lo atiende sin terminar; y con un TERM a
    # este proceso solo (por ejemplo, desde otra terminal), los hijos no reciben nada. En los dos
    # casos, lo que los para es esto.
    # shellcheck disable=SC2317  # la llaman las trampas
    parar_hijos() {
        for p in $hijos; do kill "$p" 2>/dev/null || true; done
        for p in $hijos; do wait "$p" 2>/dev/null || true; done
        hijos=""
    }
    trap 'parar_hijos' EXIT
    trap 'parar_hijos; exit 130' INT
    trap 'parar_hijos; exit 143' TERM
    trap 'parar_hijos; exit 129' HUP
    escucha() {
        node -e 'const s = require("node:net").connect(Number(process.argv[1]), "127.0.0.1");
            s.on("connect", () => process.exit(0)); s.on("error", () => process.exit(1));' "$1"
    }
    vivos() { for p in $hijos; do kill -0 "$p" 2>/dev/null || return 1; done; }
    if escucha "$puerto_vite"; then
        echo "el puerto $puerto_vite ya está ocupado (¿otra demo?): MAE_WEB_PUERTO" >&2
        exit 1
    fi
    (cd "$raiz" && exec node node_modules/vite/bin/vite.js --clearScreen false) &
    hijos="$hijos $!"
    # El estado de una ejecución anterior no vale: «listo» es que este almacén terminó su primera pasada.
    rm -f "$dir_lector/estado.json"
    node "$raiz/desarrollo/lector.ts" &
    hijos="$hijos $!"
    # Listos: Vite escucha, y el almacén terminó su primera pasada (estado.json).
    limite=$(($(date +%s) + 120))
    until escucha "$puerto_vite" && [ -f "$dir_lector/estado.json" ]; do
        if ! vivos; then echo "algo no arrancó (mira arriba)" >&2; exit 1; fi
        if [ "$(date +%s)" -gt "$limite" ]; then echo "no estuvo listo en 120 s" >&2; exit 1; fi
        sleep 1
    done
    base="http://127.0.0.1:$puerto_vite/_/editor/demo/"
    cat <<FIN

Listo. En el navegador (por C, por el mismo Vite):
  como editor-a: $base?editor=editor-a
  como editor-b: $base?editor=editor-b   (en otro navegador o en una ventana privada)
Las páginas del almacén de lectura: $dir_lector/paginas/ (índice en indice.json)
Ctrl-C para todo. El demonio sigue en marcha: scripts/entorno.sh parar.
FIN
    while vivos; do sleep 1; done
    echo "uno de los servicios se paró: se paran los demás" >&2
    exit 1
    ;;
token)
    shift
    if [ $# -lt 1 ] || [ $# -gt 2 ]; then
        echo "uso: (umask 077; $0 token IDENTIDAD [TTL] > fichero)" >&2
        exit 2
    fi
    contenedor=$(compose ps -q demonio)
    if [ -z "$contenedor" ]; then
        echo "el demonio no está en marcha: scripts/entorno.sh arrancar" >&2
        exit 1
    fi
    MAE_WEB_CONTENEDOR_DEMONIO=$contenedor exec node "$raiz/desarrollo/ws.ts" token "$@"
    ;;
estado)
    compose ps
    MAE_WEB_RAIZ=$raiz node -e 'import(process.env.MAE_WEB_RAIZ + "/desarrollo/entorno.ts").then((e) => {
        console.log("demonio", e.huellaDemonio());
        for (const ed of e.EDITORES) console.log(ed, e.huellaEditor(ed));
    })'
    ;;
pruebas)
    shift
    if [ $# -eq 0 ]; then
        echo "uso: $0 pruebas ORDEN [ARGS…]" >&2
        exit 2
    fi
    if ! docker image inspect "$imagen" >/dev/null 2>&1; then
        echo "no está la imagen $imagen: primero scripts/entorno.sh construir" >&2
        exit 1
    fi
    if [ "${MAE_WEB_OIDC:-}" = 1 ]; then
        exigir_authentik
        # Para las pruebas de OIDC: el trabajador de authentik (desarrollo/authentik.ts, ak shell).
        MAE_WEB_CONTENEDOR_TRABAJADOR=$(compose_authentik ps -q trabajador)
        export MAE_WEB_CONTENEDOR_TRABAJADOR
    fi
    # Las que falten se generan (las que hay no se tocan), con un cerrojo: dos ejecuciones a la vez
    # nunca generan la misma a medias. Así una identidad nueva (el lector) llega también a
    # las copias que ya tenían las otras.
    # El cerrojo, en el directorio del entorno (así lo sigue en las copias de los mutantes, que lo
    # enlazan); el directorio, cerrado (0700) si lo crea esto.
    dir_entorno="${MAE_WEB_DIR_ENTORNO:-$raiz/.cache/entorno}"
    mkdir -p "$(dirname "$dir_entorno")"
    mkdir -p -m 700 "$dir_entorno"
    flock "$dir_entorno/identidades.cerrojo" node "$raiz/desarrollo/identidades.ts"
    # Lo que dejó una ejecución que no pudo limpiar (la mataron con SIGKILL, o Docker falló al
    # quitarlo): la que ya no vive. Las que siguen vivas (otra ejecución a la vez) no se tocan. Un
    # directorio sin pid (cortada justo al crearlo, o a medio limpiar) cuenta como dejado al minuto.
    for viejo in "$raiz"/.cache/pruebas-demonio/*; do
        # Solo directorios de verdad con nombre de identificador: un enlace no (rm -rf seguiría su
        # destino), ni nada que no haya creado esto.
        if [ -L "$viejo" ] || [ ! -d "$viejo" ]; then continue; fi
        case "$(basename "$viejo")" in
            [0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]) ;;
            *) continue ;;
        esac
        # Un pid vacío (pillado entre crearlo y escribirlo) cuenta como sin pid.
        if [ -s "$viejo/pid" ]; then
            if kill -0 "$(cat "$viejo/pid")" 2>/dev/null; then continue; fi
        elif [ -z "$(find "$viejo" -maxdepth 0 -mmin +1)" ]; then
            continue
        fi
        # El directorio solo se borra si el demonio se pudo quitar: si no, queda para la siguiente.
        if docker compose -p "$proyecto-pruebas-$(basename "$viejo")" -f "$raiz/desarrollo/compose.yml" \
            down -v --remove-orphans >/dev/null 2>&1; then
            rm -rf "$viejo"
        else
            echo "aviso: no se pudo quitar el demonio de pruebas $(basename "$viejo"); se reintentará" >&2
        fi
    done
    id=$(od -An -N4 -tx1 /dev/urandom | tr -d ' \n')
    # Sin identificador, el directorio de abajo sería el de todos (y limpiar() lo borraría).
    case "$id" in
        [0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]) ;;
        *) echo "no se pudo sacar un identificador al azar" >&2; exit 1 ;;
    esac
    efimero="$proyecto-pruebas-$id"
    dir="$raiz/.cache/pruebas-demonio/$id"
    mkdir -p "$raiz/.cache/pruebas-demonio"
    # Sin -p: si el directorio ya existe (el mismo identificador), falla en vez de compartirlo.
    mkdir "$dir"
    echo "$$" > "$dir/pid"
    mkdir "$dir/publico"
    MAE_WEB_DIR_PUBLICO="$dir/publico"
    export MAE_WEB_DIR_PUBLICO
    # Con MAE_WEB_SIEMBRA_ORG=1, la prueba de la siembra de MAE: los datos en un volumen
    # (desarrollo/compose.siembra.yml), porque sembrar y exportar van con el demonio parado.
    siembra=()
    [ "${MAE_WEB_SIEMBRA_ORG:-}" != 1 ] || siembra=(-f "$raiz/desarrollo/compose.siembra.yml")
    pruebas() {
        docker compose -p "$efimero" -f "$raiz/desarrollo/compose.yml" \
            -f "$raiz/desarrollo/compose.pruebas.yml" "${siembra[@]}" "${oidc[@]}" "$@"
    }
    # mae-daemon en un contenedor aparte, con los datos del demonio (parado) y el repositorio.
    mae_aparte() {
        pruebas run --rm --no-deps -T --entrypoint mae-daemon \
            -v "$dir/repo:/semilla:ro,Z" -v "$dir/exportado:/exportado:Z" demonio \
            --config /etc/mae-web/daemon.toml --data-dir /datos/kb "$@"
    }
    # Se quita al salir, también si algo falla o se interrumpe (los datos están en memoria: con el
    # contenedor se van).
    # shellcheck disable=SC2317  # la llama trap
    limpiar() {
        # El directorio (y su pid) solo se borra si el demonio se pudo quitar: si no, la siguiente
        # ejecución lo ve como dejado y lo intenta otra vez.
        if pruebas down -v --remove-orphans >/dev/null 2>&1; then
            rm -rf "$dir"
        else
            echo "aviso: no se pudo quitar el demonio de pruebas $id; se reintentará" >&2
        fi
    }
    trap limpiar EXIT
    trap 'exit 130' INT
    trap 'exit 143' TERM
    trap 'exit 129' HUP
    # Un puerto libre ahora puede no estarlo al arrancar. Si lo tomó otro contenedor, el arranque
    # falla y se prueba con otro, unas pocas veces. Si lo tomó otro proceso, Docker no lo ve: la
    # siembra le habla y falla, porque no tiene la huella fijada del demonio (falla, nunca habla con
    # otro como si fuera el demonio).
    intento=1
    while :; do
        # Dos libres (la colaboración y el escucha de /ws) entre 9500 y 9999, no unos que dé el
        # sistema: Docker sin privilegios no reenvía los puertos del rango efímero (32768 en
        # adelante), que es de donde salen esos. Los dos abiertos a la vez: no puede salir el mismo.
        # MAE_WEB_PUERTOS_PRUEBAS="COLABORACION WS" los fija (para no tocar los de otros entornos de la
        # máquina); si no, dos al azar.
        if [ -n "${MAE_WEB_PUERTOS_PRUEBAS:-}" ]; then
            uno=${MAE_WEB_PUERTOS_PRUEBAS% *}
            otro=${MAE_WEB_PUERTOS_PRUEBAS#* }
            for p in "$uno" "$otro"; do
                case "$p" in
                    '' | *[!0-9]* | 0*) echo "MAE_WEB_PUERTOS_PRUEBAS: dos puertos, «COLABORACION WS»" >&2; exit 2 ;;
                esac
            done
            puertos="$uno $otro"
        else
        puertos=$(node -e '
            const net = require("node:net");
            const abiertos = [];
            const probar = (n) => {
              if (n === 0) process.exit(1);
              const p = 9500 + Math.floor(Math.random() * 500);
              const s = net.createServer();
              s.once("error", () => probar(n - 1));
              s.listen(p, "127.0.0.1", () => {
                abiertos.push(s);
                if (abiertos.length < 2) return probar(n - 1);
                console.log(abiertos.map((a) => a.address().port).join(" "));
                for (const a of abiertos) a.close();
              });
            };
            probar(50);')
        fi
        MAE_WEB_PUERTO_DEMONIO=${puertos% *}
        MAE_WEB_PUERTO_WS=${puertos#* }
        export MAE_WEB_PUERTO_DEMONIO MAE_WEB_PUERTO_WS
        if pruebas up -d --wait; then break; fi
        if [ "$intento" -ge 3 ]; then
            pruebas logs --tail 20 demonio >&2
            echo "el demonio de las pruebas no arrancó (mira su registro, arriba)" >&2
            exit 1
        fi
        pruebas down -v --remove-orphans >/dev/null 2>&1 || true
        intento=$((intento + 1))
    done
    # El escucha HTTPS se abre después que el de colaboración: hasta que contesta, no está listo.
    if ! node "$raiz/desarrollo/ws.ts" esperar; then
        pruebas logs --tail 20 demonio >&2
        echo "el escucha WebSocket del demonio de las pruebas no contestó (mira su registro, arriba)" >&2
        exit 1
    fi
    # Para los tokens (desarrollo/ws.ts): `mae-daemon token mint` en este contenedor.
    MAE_WEB_CONTENEDOR_DEMONIO=$(pruebas ps -q demonio)
    MAE_WEB_DEMONIO_EFIMERO=1
    export MAE_WEB_CONTENEDOR_DEMONIO MAE_WEB_DEMONIO_EFIMERO
    node "${MAE_WEB_SEMILLA:-$raiz/desarrollo/semilla.ts}"
    if [ "${MAE_WEB_SIEMBRA_ORG:-}" = 1 ]; then
        # La siembra de MAE (DAEMON_ADMIN §7b) de los vectores de org-literal-v1: el plan en seco
        # (JSON), aplicarlo con su plan_hash (la KB es de la identidad del demonio), y otra vez (no
        # escribe nada); y el lector, miembro. Lo que dice cada paso queda en $dir para la prueba.
        kb_siembra="${MAE_WEB_SIEMBRA_KB:-org-literal}"
        if [ -n "${MAE_WEB_SIEMBRA_REPO:-}" ]; then
            git clone -q --no-hardlinks "$MAE_WEB_SIEMBRA_REPO" "$dir/repo"
        else
            node "$raiz/desarrollo/repo-org-literal.ts" "$dir/repo"
        fi
        mkdir -m 777 "$dir/exportado"
        pruebas stop demonio
        mae_aparte kb seed --dry-run --json --git /semilla --rev HEAD > "$dir/plan.json"
        plan_hash=$(node -e '
            const p = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf-8"));
            if (!p.ok || p.refusals.length) { console.error("el plan rechaza:", JSON.stringify(p.refusals)); process.exit(1); }
            console.log(p.plan_hash);' "$dir/plan.json")
        mae_aparte kb seed --git /semilla --rev HEAD --kb-id "$kb_siembra" --plan-hash "$plan_hash" \
            > "$dir/aplicar.txt" 2>&1 || { cat "$dir/aplicar.txt" >&2; exit 1; }
        mae_aparte kb seed --git /semilla --rev HEAD --kb-id "$kb_siembra" --plan-hash "$plan_hash" \
            > "$dir/aplicar-otra-vez.txt" 2>&1 || { cat "$dir/aplicar-otra-vez.txt" >&2; exit 1; }
        # El lector, viewer de la KB sembrada, como de la nativa (kb member, MAE #887, 0.14.150; con
        # el demonio parado, como la siembra): la prueba la lee como él, con kb/query.list y get.
        mae_aparte kb member add --kb-id "$kb_siembra" --member "$(cat "$dir_entorno/identidades/lector.huella")" \
            --role viewer --label lector > "$dir/miembro.txt" 2>&1 || { cat "$dir/miembro.txt" >&2; exit 1; }
        # Y editor-a, editora: la prueba cambia títulos con el editor y la vuelta lo comprueba.
        mae_aparte kb member add --kb-id "$kb_siembra" --member "$(cat "$dir_entorno/identidades/editor-a.huella")" \
            --role editor --label editor-a > "$dir/miembro-editor.txt" 2>&1 || { cat "$dir/miembro-editor.txt" >&2; exit 1; }
        pruebas up -d --wait
        node "$raiz/desarrollo/ws.ts" esperar
        MAE_WEB_SIEMBRA_DIR="$dir"
        export MAE_WEB_SIEMBRA_DIR
    fi
    # Sin exec: la limpieza tiene que correr al terminar. El código de salida es el de ORDEN.
    set +e
    "$@"
    codigo=$?
    set -e
    if [ "${MAE_WEB_SIEMBRA_ORG:-}" = 1 ] && [ -z "${MAE_WEB_SIEMBRA_REPO:-}" ]; then
        # La vuelta: exportar con el demonio parado y comparar byte a byte con N(F) de cada vector.
        pruebas stop demonio
        mae_aparte kb export --kb-id org-literal --out /exportado --force
        # Con lo que la prueba cambió (cambios.json: ruta → lo que tiene que exportar), si lo cambió.
        cambios=()
        [ ! -f "$dir/cambios.json" ] || cambios=("$dir/cambios.json")
        node "$raiz/desarrollo/comparar-exportado.ts" "$dir/exportado" "${cambios[@]}" || codigo=1
    fi
    exit "$codigo"
    ;;
authentik)
    # El authentik de desarrollo: los secretos que falten (desarrollo/authentik.ts), la base, el
    # servidor y el trabajador, y la configuración (el blueprint, las contraseñas y los TOTP de los
    # usuarios de prueba). Escucha en 127.0.0.1:MAE_WEB_PUERTO_AUTHENTIK (9476); la URI de vuelta es la
    # del Vite de MAE_WEB_PUERTO (5179). Para otro puerto de Vite, se vuelve a correr esto.
    case "${MAE_WEB_PUERTO_AUTHENTIK:-9476}" in
        '' | *[!0-9]*) echo "MAE_WEB_PUERTO_AUTHENTIK no es un puerto" >&2; exit 2 ;;
    esac
    export MAE_WEB_PUERTO="$puerto_origen"
    mkdir -p "$raiz/.cache"
    node "$raiz/desarrollo/authentik.ts" preparar
    if ! compose_authentik up -d --wait; then
        compose_authentik logs --tail 30 >&2
        echo "authentik no arrancó (mira su registro, arriba)" >&2
        exit 1
    fi
    MAE_WEB_CONTENEDOR_TRABAJADOR=$(compose_authentik ps -q trabajador)
    export MAE_WEB_CONTENEDOR_TRABAJADOR
    node "$raiz/desarrollo/authentik.ts" configurar
    cat <<FIN
authentik de desarrollo en http://localhost:${MAE_WEB_PUERTO_AUTHENTIK:-9476}/ (usuarios usuario1, usuario2 y usuario3;
sus secretos, en .cache/authentik/usuarios.json). El demonio con OIDC: MAE_WEB_OIDC=1 scripts/entorno.sh
arrancar (o pruebas). Para parar: scripts/entorno.sh authentik-parar.
FIN
    ;;
authentik-parar)
    compose_authentik down
    ;;
authentik-borrar)
    # Los datos de authentik (su base); los secretos de .cache/authentik quedan.
    compose_authentik down -v
    ;;
parar)
    compose down
    ;;
borrar)
    compose down -v
    ;;
*)
    echo "uso: $0 construir|arrancar|demo|servicios|token|estado|pruebas|parar|borrar|authentik|authentik-parar|authentik-borrar" >&2
    exit 2
    ;;
esac
