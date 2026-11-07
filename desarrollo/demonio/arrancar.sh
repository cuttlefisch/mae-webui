#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-or-later
# Arranque de mae-daemon en el entorno de desarrollo: autoriza las identidades desechables de
# /identidades/autorizadas.txt (las genera desarrollo/identidades.ts), deja la clave pública del
# demonio en /publico/demonio.pub para que los clientes la fijen, y arranca.
set -eu

d() { mae-daemon --config /etc/mae-web/daemon.toml --data-dir /datos/kb --socket /run/mae/kb.sock "$@"; }
mkdir -p /datos/identidad /run/mae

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
exec mae-daemon --config /etc/mae-web/daemon.toml --data-dir /datos/kb --socket /run/mae/kb.sock
