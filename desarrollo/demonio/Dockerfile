# SPDX-License-Identifier: GPL-3.0-or-later
# Imagen de mae-daemon para el entorno de desarrollo. El binario lo compila
# scripts/entorno.sh desde la fuente de MAE en el commit fijado (desarrollo/fijado.env), en un
# contenedor con memoria limitada; aquí solo se copia.
ARG BASE_IMAGE
FROM ${BASE_IMAGE}
# git: `mae-daemon kb seed` lee el repositorio con git (la prueba de la siembra, MAE 0.14.145), y
# pide git 2.40 o más (`git check-attr --source`): por eso la base es trixie (git 2.47; bookworm
# trae la 2.39). Sólo git y lo que pide, sin recomendados.
RUN apt-get update && apt-get install -y --no-install-recommends git \
    && rm -rf /var/lib/apt/lists/* \
    && git --version
COPY mae-daemon /usr/local/bin/mae-daemon
COPY arrancar.sh /usr/local/bin/arrancar-demonio
COPY daemon.toml /etc/mae-web/daemon.toml
ENTRYPOINT ["/bin/sh", "/usr/local/bin/arrancar-demonio"]
