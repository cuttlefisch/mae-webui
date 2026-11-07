# SPDX-License-Identifier: GPL-3.0-or-later
# Imagen de mae-daemon para el entorno de desarrollo. El binario lo compila
# scripts/entorno.sh desde la fuente de MAE en el commit fijado (desarrollo/fijado.env), en un
# contenedor con memoria limitada; aquí solo se copia.
ARG BASE_IMAGE
FROM ${BASE_IMAGE}
COPY mae-daemon /usr/local/bin/mae-daemon
COPY arrancar.sh /usr/local/bin/arrancar-demonio
COPY daemon.toml /etc/mae-web/daemon.toml
ENTRYPOINT ["/bin/sh", "/usr/local/bin/arrancar-demonio"]
