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
#   - la comprobación de salud de la imagen la da por sana;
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
# Lo que escribe no lleva el secreto: lo compara, dentro de un contenedor, con el del volumen.
docker logs "$c" 2>&1 | docker run --rm -i --network none -v "$v:/s:ro" --entrypoint sh "$imagen" -c \
  '! grep -qFf /s/cliente-oidc' || fallo "lo que escribe el servidor lleva el secreto"
# 3. SIGTERM: sale con 0 y lo dice.
docker stop -t 20 "$c" >/dev/null || montaje "docker stop"
salida=$(docker inspect -f '{{.State.ExitCode}}' "$c")
[ "$salida" = 0 ] || fallo "con SIGTERM sale con $salida y no 0"
docker logs "$c" 2>&1 | grep -q '^servidor: cerrado$' || fallo "con SIGTERM no dice «servidor: cerrado»"
echo "imagen: bien (sana a los ~$((i * 2)) s, como node, sin el secreto en lo que escribe; SIGTERM, 0)"
