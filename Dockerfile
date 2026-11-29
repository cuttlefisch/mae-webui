# SPDX-License-Identifier: GPL-3.0-or-later
# La imagen del servidor (src/servicio/bff/principal.ts): el lector, la sesión OIDC y el editor a través
# del servidor, en HTTP detrás del proxy que pone TLS. Qué lleva, cómo se configura y qué tiene que
# hacer el proxy: docs/despliegue.org.
#
#   docker build -t mae-web-servidor .
#
# En la raíz del repositorio: lo que se construye (el editor) y lo que corre (el servidor) son de aquí,
# y el contexto lo limita .dockerignore a lo que hace falta (nunca .cache/, donde están los secretos de
# desarrollo).
#
# La imagen de Node, la misma que la integración continua (.gitlab-ci.yml, NODE_IMAGE), por digest:
# pruebas/test_imagen.py comprueba que son la misma.
ARG NODE_IMAGE=node:22-slim@sha256:4b150b48b4116e2a22f2c39cc27025fbf4f153e2078fd3b14d159fdb5c7279da

# --- La construcción del editor (npm run construir:editor: MAE_WEB_IDENTIDAD=servidor). ---
FROM ${NODE_IMAGE} AS construccion
WORKDIR /src
COPY package.json package-lock.json ./
# Como en la integración continua: sin scripts de instalación (ningún paquete ejecuta nada al instalarse).
RUN npm ci --no-audit --no-fund --ignore-scripts
COPY tsconfig.json vite.config.ts ./
COPY desarrollo/ desarrollo/
COPY vendor/ vendor/
COPY src/ src/
# El origen del lector para el enlace «Ver» del editor (opcional; vacío, sin enlace).
ARG MAE_WEB_LECTOR_URL=""
# La versión (el commit de la imagen, como la del servidor, más abajo): el pie de la columna izquierda.
ARG MAE_WEB_VERSION=desarrollo
RUN npm run construir:editor

# --- Lo que corre: Node, el código del servidor y el editor construido. Ningún paquete de npm: el
# servidor solo usa los módulos de Node (pruebas/test_imagen.py lo comprueba). Node ejecuta el
# TypeScript tal cual (quita los tipos al cargar), sin escribir nada. ---
FROM ${NODE_IMAGE}
WORKDIR /app
# package.json: "type": "module" (los .ts son módulos ES).
COPY package.json LICENSE ./
COPY src/ src/
COPY --from=construccion /src/dist-editor/ dist-editor/
# Todo es de root (644/755): node (uid 1000), con quien corre, no puede cambiar nada de esto.
USER node
# La construcción que escribe cada línea del registro de actividad (docs/despliegue.org): el commit,
# --build-arg MAE_WEB_VERSION=<commit>. Sin él, «desarrollo».
ARG MAE_WEB_VERSION=desarrollo
ENV NODE_ENV=production \
    MAE_WEB_ESCUCHA=0.0.0.0 \
    MAE_WEB_PUERTO=8080 \
    MAE_WEB_VERSION=${MAE_WEB_VERSION}
EXPOSE 8080
# GET /_/ sin sesión: la página de entrar (200, con su enlace a /_/entrar), del propio servidor, sin
# preguntar al proveedor ni al demonio. Si se cambia MAE_WEB_ESCUCHA a una dirección que no es la de todas, esto no
# llega (docs/despliegue.org).
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.MAE_WEB_PUERTO}/_/`, { redirect: 'manual' }).then(async (r) => process.exit(r.status === 200 && (await r.text()).includes('href=\"/_/entrar\"') ? 0 : 1), () => process.exit(1))"]
CMD ["node", "src/servicio/bff/principal.ts"]
