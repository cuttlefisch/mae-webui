#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-or-later
# Trae las piezas del sitio de MAE de vendor/mae-sitio/ (vendor/mae-sitio/PROCEDENCIA.org) del
# repositorio de MAE, en el commit de vendor/mae-sitio/fijado.env, y las compara con las de aquí.
#
#   scripts/traer-mae-sitio.sh comprobar    # compara; sale con 1 si algo difiere o sobra
#   scripts/traer-mae-sitio.sh actualizar   # copia lo del commit fijado en vendor/mae-sitio/
#
# La URL del repositorio no va en este script: se pasa en MAE_FUENTE_URL. En la integración continua se
# clona con el token del trabajo en una cabecera por variables de entorno de git, nunca en la URL.
set -eu

modo=${1:-comprobar}
case "$modo" in
    comprobar|actualizar) ;;
    *) echo "uso: $0 comprobar|actualizar" >&2; exit 2 ;;
esac

raiz=$(cd "$(dirname "$0")/.." && pwd)
vendor="$raiz/vendor/mae-sitio"
# shellcheck disable=SC1091
. "$vendor/fijado.env"

# Lo que hay aquí, y de dónde sale en MAE ("-" si no sale de MAE).
pares="palette.css:shared/site/web/palette/dist/palette.css
publico/prepaint.js:shared/site/web/router/dist/prepaint.js
router.js:shared/site/web/router/dist/router.js
router.d.ts:-
LICENSE-mae:LICENSE
COPYING-GPL-3.0:-
fijado.env:-
PROCEDENCIA.org:-"

# Nada de más.
(cd "$vendor" && find . -type f | sed 's|^\./||') | while read -r f; do
    if ! printf '%s\n' "$pares" | cut -d: -f1 | grep -qxF "$f"; then
        echo "SOBRA: vendor/mae-sitio/$f" >&2
        exit 1
    fi
done

: "${MAE_FUENTE_URL:?falta MAE_FUENTE_URL: la URL del repositorio de MAE no va en el repositorio}"
fuente=$(mktemp -d "${TMPDIR:-/tmp}/mae-sitio.XXXXXX")
trap 'rm -rf "$fuente"' EXIT INT TERM
git -C "$fuente" init -q
git -C "$fuente" fetch -q --depth 1 --filter=blob:none "$MAE_FUENTE_URL" "$COMMIT"
echo "fuente: MAE en $COMMIT"

mal=0
printf '%s\n' "$pares" | while IFS=: read -r aqui alli; do
    [ "$alli" = "-" ] && continue
    git -C "$fuente" cat-file blob "$COMMIT:$alli" > "$fuente/.f"
    if [ "$modo" = actualizar ]; then
        mkdir -p "$(dirname "$vendor/$aqui")"
        cp "$fuente/.f" "$vendor/$aqui"
        echo "copiado: $aqui"
    elif ! cmp -s "$fuente/.f" "$vendor/$aqui"; then
        echo "DIFIERE: vendor/mae-sitio/$aqui no es $alli en $COMMIT" >&2
        exit 1
    fi
done || mal=1
[ "$mal" = 0 ] || exit 1
[ "$modo" = comprobar ] && echo "vendor/mae-sitio/: igual que MAE en $COMMIT"
exit 0
