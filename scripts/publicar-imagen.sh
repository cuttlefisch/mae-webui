#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-or-later
# Publica la imagen del servidor ya construida y probada (scripts/probar-imagen.sh) como
# <registro>/servidor:<commit>, relee su digest en el registro y lo deja en digest.env:
#
#   sh scripts/publicar-imagen.sh <imagen-local>
#
# digest.env (un artefacto del trabajo): MAE_WEB_REGISTRO, MAE_WEB_COMMIT y MAE_WEB_DIGEST_SERVIDOR, para
# fijar la imagen por digest en la configuración de despliegue.
#
# Necesita CI_REGISTRY, CI_REGISTRY_USER, CI_REGISTRY_PASSWORD (por la entrada estándar de docker login,
# nunca en un argumento), CI_REGISTRY_IMAGE y CI_COMMIT_SHA. buildx relee con su propia conexión TLS: el
# trabajo llama antes a update-ca-certificates.
set -eu
local_=${1:?uso: publicar-imagen.sh <imagen-local>}
: "${CI_REGISTRY:?}" "${CI_REGISTRY_USER:?}" "${CI_REGISTRY_PASSWORD:?}" "${CI_REGISTRY_IMAGE:?}" "${CI_COMMIT_SHA:?}"
printf '%s\n' "$CI_REGISTRY_PASSWORD" | docker login -u "$CI_REGISTRY_USER" --password-stdin "$CI_REGISTRY" >/dev/null
destino="$CI_REGISTRY_IMAGE/servidor:$CI_COMMIT_SHA"
docker tag "$local_" "$destino"
docker push -q "$destino" >/dev/null
digest=$(docker inspect --format '{{index .RepoDigests 0}}' "$destino")
digest=${digest#*@}
remoto=$(docker buildx imagetools inspect "$destino" --format '{{json .Manifest.Digest}}' | tr -d '"')
if [ -z "$remoto" ] || [ "$remoto" != "$digest" ]; then
  echo "FALLO: el registro dice '$remoto' y se subió '$digest'" >&2
  exit 1
fi
{
  printf 'MAE_WEB_REGISTRO=%s\n' "$CI_REGISTRY_IMAGE/servidor"
  printf 'MAE_WEB_COMMIT=%s\n' "$CI_COMMIT_SHA"
  printf 'MAE_WEB_DIGEST_SERVIDOR=%s\n' "$digest"
} >digest.env
cat digest.env
