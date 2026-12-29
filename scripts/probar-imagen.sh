#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-or-later
# Prueba la imagen del servidor (Dockerfile) como la corre quien la despliega (docs/despliegue.org):
#
#   sh scripts/probar-imagen.sh <imagen>
#
# - Una configuración con una variable MAE_WEB_ desconocida no arranca: sale con 2.
# - Con una configuración buena, de solo lectura, sin capacidades, sin privilegios nuevos y sin red, y
#   el secreto del cliente en un volumen de solo lectura:
#   - corre como node (uid 1000);
#   - sin herramientas de desarrollo (npm, npx, corepack, yarn), y con los paquetes del sistema de
#     pruebas/datos/imagen/paquetes.txt, ni uno más ni uno menos;
#   - la comprobación de salud de la imagen la da por sana;
#   - la salud y las métricas, en el puerto interno (9464) y no en el público;
#   - lo que escribe no lleva el secreto;
#   - con SIGTERM (docker stop) sale con 0 y dice «cerrado».
#
# Sale con 1 si falló una comprobación (su línea «FALLO: …») y con 2 si no se pudo comprobar (Docker).
# POSIX sh: en la integración continua corre en docker:cli (busybox). Solo usa el demonio de Docker, así
# que vale igual con un demonio remoto (dind): nada se monta desde el directorio de trabajo. El secreto
# lo genera un contenedor dentro del volumen y nunca sale de él: ni en argumentos, ni en el entorno, ni
# en la salida.
set -eu
imagen=${1:?uso: probar-imagen.sh <imagen>}
# Único aunque dos pruebas compartan demonio.
sufijo=${CI_JOB_ID:-$(od -An -N4 -tx4 /dev/urandom | tr -d ' ')}
c="probar-imagen-$sufijo"
v="probar-imagen-$sufijo"
fallo() {
  echo "FALLO: $*"
  exit 1
}
montaje() {
  echo "NO SE PUDO COMPROBAR: $*" >&2
  exit 2
}
limpiar() {
  docker rm -f "$c" "$c-mala" >/dev/null 2>&1 || true
  docker volume rm -f "$v" >/dev/null 2>&1 || true
}
trap limpiar EXIT

# La configuración de ejemplo (docs/despliegue.org), con nombres de .example.
configuracion() {
  printf '%s\n' \
    -e MAE_WEB_ORIGEN=https://servidor.example \
    -e MAE_WEB_OIDC_EMISOR=https://idp.example/application/o/mae-web/ \
    -e MAE_WEB_OIDC_CLIENTE=mae-web \
    -e MAE_WEB_OIDC_SECRETO_FICHERO=/run/secretos/cliente-oidc \
    -e MAE_WEB_OIDC_AUDIENCIA=https://mae.example/ \
    -e MAE_WEB_DEMONIO=https://demonio.example \
    -e MAE_WEB_EDITOR=/app/dist-editor
}

docker image inspect "$imagen" >/dev/null 2>&1 || montaje "no hay imagen $imagen"
docker volume create "$v" >/dev/null || montaje "no se crea el volumen"
# El secreto: 48 cifras hexadecimales al azar, escritas por un contenedor en el volumen (legible por
# node, que no es su dueño).
docker run --rm --network none --user 0 -v "$v:/s" --entrypoint sh "$imagen" -c \
  'umask 022; node -e "process.stdout.write(require(\"node:crypto\").randomBytes(24).toString(\"hex\"))" > /s/cliente-oidc' ||
  montaje "no se escribe el secreto en el volumen"

# 1. Una MAE_WEB_ desconocida: no arranca (2), y lo dice.
# shellcheck disable=SC2046
if docker run --name "$c-mala" --network none --read-only --cap-drop ALL \
  --security-opt no-new-privileges -v "$v:/run/secretos:ro" $(configuracion) \
  -e MAE_WEB_QUE_NO_EXISTE=1 "$imagen" >/dev/null 2>&1; then rc=0; else rc=$?; fi
[ "$rc" -eq 2 ] || fallo "con una MAE_WEB_ desconocida, salida $rc y no 2"
docker logs "$c-mala" 2>&1 | grep -q 'MAE_WEB_QUE_NO_EXISTE' || fallo "la configuración mala no nombra la variable"

# 2. La buena, endurecida como dice docs/despliegue.org.
# shellcheck disable=SC2046
docker run -d --name "$c" --network none --read-only --cap-drop ALL \
  --security-opt no-new-privileges -v "$v:/run/secretos:ro" $(configuracion) "$imagen" >/dev/null ||
  montaje "no arranca el contenedor"
uid=$(docker exec "$c" id -u) || fallo "el contenedor no sigue en marcha"
[ "$uid" = 1000 ] || fallo "corre como el uid $uid, no como node (1000)"
# Sin herramientas de desarrollo: ni npm, ni npx, ni corepack, ni yarn.
sobran=$(docker exec "$c" sh -c 'for p in npm npx corepack yarn yarnpkg; do command -v "$p"; done; ls -d /usr/local/lib/node_modules /opt/yarn-* 2>/dev/null' || true)
[ -z "$sobran" ] || fallo "la imagen lleva herramientas de desarrollo: $(echo "$sobran" | tr '\n' ' ')"
# Los paquetes del sistema, exactamente los de la lista (cambia con la imagen de Node: se actualiza en
# el mismo pull request que NODE_IMAGE, y se mira qué entra).
lista="$(dirname "$0")/../pruebas/datos/imagen/paquetes.txt"
[ -r "$lista" ] || montaje "no hay $lista"
paquetes=$(docker exec "$c" dpkg-query -W -f='${Package}\n' | LC_ALL=C sort) || fallo "no se pueden listar los paquetes"
esperados=$(LC_ALL=C sort "$lista")
if [ "$paquetes" != "$esperados" ]; then
  echo "$paquetes" | while read -r p; do echo "$esperados" | grep -qxF "$p" || echo "  de más: $p"; done
  echo "$esperados" | while read -r p; do echo "$paquetes" | grep -qxF "$p" || echo "  de menos: $p"; done
  fallo "los paquetes de la imagen no son los de pruebas/datos/imagen/paquetes.txt"
fi
i=0
estado=starting
while [ $i -lt 45 ]; do
  estado=$(docker inspect -f '{{.State.Health.Status}}' "$c")
  case "$estado" in healthy | unhealthy) break ;; esac
  [ "$(docker inspect -f '{{.State.Running}}' "$c")" = true ] || break
  i=$((i + 1))
  sleep 2
done
[ "$estado" = healthy ] || {
  docker logs "$c" 2>&1 | tail -5
  fallo "la comprobación de salud dice «$estado» a los $((i * 2)) s"
}
# La salud y las métricas en el puerto interno, y no en el público (dentro del contenedor: sin red,
# solo su propio 127.0.0.1).
interno() {
  docker exec "$c" node -e "fetch('http://127.0.0.1:' + process.argv[1] + process.argv[2], { redirect: 'manual' }).then(async (r) => { process.stdout.write(r.status + ' ' + (await r.text())); }, () => process.exit(1))" "$1" "$2"
}
r=$(interno 9464 /metricas) || fallo "el puerto interno no contesta /metricas"
case "$r" in "200 "*mae_web_info*) ;; *) fallo "/metricas del puerto interno no son las métricas" ;; esac
r=$(interno 8080 /metricas) || fallo "el puerto público no contesta"
case "$r" in *mae_web_*) fallo "el puerto público sirve las métricas" ;; esac
# El demonio de la configuración de ejemplo no existe: no está listo.
r=$(interno 9464 /salud/listo) || fallo "el puerto interno no contesta /salud/listo"
case "$r" in "503 "*) ;; *) fallo "/salud/listo sin demonio dice «${r%% *}» y no 503" ;; esac
# Lo que escribe no lleva el secreto: lo compara, dentro de un contenedor, con el del volumen.
docker logs "$c" 2>&1 | docker run --rm -i --network none -v "$v:/s:ro" --entrypoint sh "$imagen" -c \
  '! grep -qFf /s/cliente-oidc' || fallo "lo que escribe el servidor lleva el secreto"
# 3. SIGTERM: sale con 0 y lo dice.
docker stop -t 20 "$c" >/dev/null || montaje "docker stop"
salida=$(docker inspect -f '{{.State.ExitCode}}' "$c")
[ "$salida" = 0 ] || fallo "con SIGTERM sale con $salida y no 0"
docker logs "$c" 2>&1 | grep -q '^servidor: cerrado$' || fallo "con SIGTERM no dice «servidor: cerrado»"
echo "imagen: bien (sana a los ~$((i * 2)) s, como node, sin npm ni yarn, $(echo "$paquetes" | wc -l | tr -d ' ') paquetes de la lista, métricas solo en el interno, sin el secreto en lo que escribe; SIGTERM, 0)"
