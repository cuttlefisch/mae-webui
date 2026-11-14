#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-or-later
# Arranque de mae-daemon en el entorno de desarrollo: escribe la configuración con los orígenes del
# navegador que admite /ws, autoriza las identidades desechables de /identidades/autorizadas.txt (las
# genera desarrollo/identidades.ts), deja la clave pública del demonio en /publico/demonio.pub para
# que los clientes la fijen, y arranca.
set -eu

mkdir -p /datos/identidad /run/mae
# Los orígenes (ws_allowed_origins) los pone scripts/entorno.sh en MAE_WEB_ORIGENES_WS, separados por
# espacios, porque dependen del puerto de Vite. Solo orígenes http del bucle local con un puerto: otra
# cosa para el arranque. La configuración con ellos va a /run/mae (la raíz es de solo lectura).
set -f
lista=""
for o in ${MAE_WEB_ORIGENES_WS:?falta MAE_WEB_ORIGENES_WS}; do
    case "$o" in
        http://127.0.0.1:[1-9]* | http://localhost:[1-9]*) ;;
        *) echo "origen no admitido en MAE_WEB_ORIGENES_WS: $o" >&2; exit 1 ;;
    esac
    case "${o##*:}" in
        *[!0-9]*) echo "origen no admitido en MAE_WEB_ORIGENES_WS: $o" >&2; exit 1 ;;
    esac
    lista="$lista${lista:+, }\"$o\""
done
set +f
n=$(grep -c '^ws_allowed_origins = \[\]$' /etc/mae-web/daemon.toml || true)
if [ "$n" != 1 ]; then
    echo "daemon.toml tiene que llevar la línea «ws_allowed_origins = []» una vez" >&2
    exit 1
fi
sed "s|^ws_allowed_origins = \[\]\$|ws_allowed_origins = [$lista]|" /etc/mae-web/daemon.toml \
    > /run/mae/daemon.toml

d() { mae-daemon --config /run/mae/daemon.toml --data-dir /datos/kb --socket /run/mae/kb.sock "$@"; }

while read -r algoritmo clave etiqueta; do
    case "$algoritmo" in
        mae-ed25519) ;;
        *) continue ;;
    esac
    # Ya autorizada, tal cual: nada que hacer. Con la misma etiqueta y otra clave, `authorize` falla
    # (las etiquetas son únicas) y el arranque se para: las identidades se regeneraron sin borrar los
    # datos del demonio (scripts/entorno.sh borrar).
    if ! grep -qxF "$algoritmo $clave $etiqueta" /datos/identidad/authorized_keys 2>/dev/null; then
        d authorize "$algoritmo" "$clave" "$etiqueta"
    fi
done < /identidades/autorizadas.txt

d identity >/dev/null
cp /datos/identidad/id_ed25519.pub /publico/demonio.pub
exec mae-daemon --config /run/mae/daemon.toml --data-dir /datos/kb --socket /run/mae/kb.sock
