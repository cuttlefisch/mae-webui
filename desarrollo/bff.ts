// SPDX-License-Identifier: GPL-3.0-or-later
// El servidor del lector en local (ADR-0005, enmienda del
// 2026-11-21): la sesión (/_/…) con el authentik de desarrollo, como cliente confidencial
// (desarrollo/authentik/mae-web.yaml, la aplicación mae-web-lector), y el lector (/kb/…) contra un
// demonio propio en https://127.0.0.1:<MAE_WEB_PUERTO_DEMONIO_LECTOR> (9478 por omisión;
// desarrollo/demonio-lector.ts lo arranca): el del entorno solo admite el emisor del editor.
//
//   node desarrollo/bff.ts            # https://127.0.0.1:<MAE_WEB_PUERTO_LECTOR> (9477 por omisión)
//
// Hace falta `scripts/entorno.sh authentik` antes (el secreto del cliente, en
// .cache/authentik/secretos/cliente-lector, y la aplicación en authentik). El certificado TLS es nuevo
// en cada arranque, en memoria (desarrollo/tls-ws.ts): las cookies __Host- piden un origen https. Al
// demonio se le habla con NODE_EXTRA_CA_CERTS=<su certificado>, si es autofirmado.
import { crearServidor, type OpcionesServidor } from "../src/servicio/bff/servidor.ts";
import {
  APLICACION_LECTOR,
  CLIENTE_LECTOR,
  emisor,
  puertoAuthentik,
  puertoDemonioLector,
  puertoLector,
  secretoLector,
} from "./authentik.ts";
import { crearCertificadoTls } from "./tls-ws.ts";

/** El origen del servidor del lector: el de su vuelta en el blueprint. */
export const origenLector = () => `https://127.0.0.1:${String(puertoLector())}`;

/** Las opciones del servidor del lector de desarrollo (sin el secreto en ningún otro sitio). */
export function opcionesDesarrollo(): OpcionesServidor {
  const origen = origenLector();
  const demonio = `https://127.0.0.1:${String(puertoDemonioLector())}`;
  const { clave, certificado } = crearCertificadoTls();
  return {
    demonio: new URL(demonio),
    origen,
    sesiones: {
      oidc: {
        emisor: emisor(puertoAuthentik(), APLICACION_LECTOR),
        cliente: CLIENTE_LECTOR,
        // La audiencia del demonio del lector: su canonical_resource_uri (el alcance del blueprint).
        audienciaDemonio: demonio,
        vuelta: `${origen}/_/vuelta`,
        secreto: secretoLector(),
        // Una página por petición: el mismo token de acceso mientras le quede vida.
        reutilizarAcceso: true,
      },
    },
    tls: { key: clave, cert: certificado },
  };
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  const { servidor } = crearServidor(opcionesDesarrollo());
  servidor.listen(puertoLector(), "127.0.0.1", () => {
    console.log(`lector: ${origenLector()}/_/`);
  });
}
