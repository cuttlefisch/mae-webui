// SPDX-License-Identifier: GPL-3.0-or-later
// El servidor del lector en local (ADR-0005, enmienda del
// 2026-11-21): la sesión (/_/…) con el authentik de desarrollo, como cliente confidencial
// (desarrollo/authentik/mae-web.yaml, la aplicación mae-web-lector), y el lector (/kb/…) contra un
// demonio propio en https://127.0.0.1:<MAE_WEB_PUERTO_DEMONIO_LECTOR> (9478 por omisión;
// desarrollo/demonio-lector.ts lo arranca): el del entorno solo admite el emisor del editor.
//
//   node desarrollo/bff.ts            # https://127.0.0.1:<MAE_WEB_PUERTO_LECTOR> (9477 por omisión)
//   node desarrollo/bff.ts --editor   # y el editor construido (npm run construir:editor), con su
//                                     # demonio con /ws (node desarrollo/demonio-lector.ts --editor)
//       [--firmar=<kb>,<kb>]          # y firmando cada edición en esas KB (MAE_WEB_FIRMAR_KBS)
//   node desarrollo/bff.ts --registro # con el registro de actividad (por omisión, no: la salida,
//                                     # solo las líneas de estado)
//
// Hace falta `scripts/entorno.sh authentik` antes (el secreto del cliente, en
// .cache/authentik/secretos/cliente-lector, y la aplicación en authentik). El certificado TLS es nuevo
// en cada arranque, en memoria (desarrollo/tls-ws.ts): las cookies __Host- piden un origen https. Al
// demonio se le habla con NODE_EXTRA_CA_CERTS=<su certificado>, si es autofirmado.
import { VERSION_DESARROLLO } from "../src/servicio/bff/registro.ts";
import { crearServidor, type OpcionesServidor } from "../src/servicio/bff/servidor.ts";
import { TODAS } from "../src/servicio/bff/pasarela.ts";
import {
  APLICACION_LECTOR,
  CLIENTE_LECTOR,
  emisor,
  puertoAuthentik,
  puertoDemonioLector,
  puertoLector,
  secretoLector,
} from "./authentik.ts";
import { join } from "node:path";
import { RAIZ } from "./entorno.ts";
import { crearCertificadoTls } from "./tls-ws.ts";

/** El origen del servidor del lector: el de su vuelta en el blueprint. */
export const origenLector = () => `https://127.0.0.1:${String(puertoLector())}`;

/**
 * Las opciones del servidor del lector de desarrollo (sin el secreto en ningún otro sitio). Con
 * `construccion` (la carpeta de npm run construir:editor), también el editor a través del servidor:
 * sus páginas, /ws y las rutas del editor bajo /_/, solo desde su propio origen. Con `registro`, el
 * registro de actividad en la salida (sin proxy delante: la dirección, la del socket). Con
 * `kbPorOmision`, las direcciones del sitio de antes (MAE_WEB_KB_POR_OMISION; antiguas.ts).
 */
export function opcionesDesarrollo(
  o: {
    construccion?: string;
    registro?: boolean;
    firmar?: readonly string[] | typeof TODAS;
    kbPorOmision?: string;
  } = {},
): OpcionesServidor {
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
    ...(o.construccion === undefined
      ? {}
      : {
          editor: {
            origenes: [origen],
            construccion: o.construccion,
            ...(o.firmar === undefined || o.firmar.length === 0 ? {} : { firmar: o.firmar }),
          },
        }),
    ...(o.registro === true ? { registro: { version: VERSION_DESARROLLO, proxies: 0 } } : {}),
    ...(o.kbPorOmision === undefined ? {} : { antiguas: { porOmision: o.kbPorOmision } }),
  };
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  // Con --editor, el editor construido (npm run construir:editor, en dist-editor/).
  const conEditor = process.argv.includes("--editor");
  // Con --firmar=<kb>,<kb>, el editor firma cada edición en esas KB (como MAE_WEB_FIRMAR_KBS); con
  // --firmar=*, en todas (como en producción: MAE_WEB_FIRMAR_KBS=*).
  const textoFirmar = process.argv
    .find((a) => a.startsWith("--firmar="))
    ?.slice("--firmar=".length)
    .trim();
  const firmar =
    textoFirmar === "*"
      ? TODAS
      : textoFirmar
          ?.split(",")
          .map((k) => k.trim())
          .filter((k) => k !== "");
  // Con --kb-por-omision=<kb>, las direcciones del sitio de antes (como MAE_WEB_KB_POR_OMISION).
  const kbPorOmision = process.argv
    .find((a) => a.startsWith("--kb-por-omision="))
    ?.slice("--kb-por-omision=".length);
  const { servidor } = crearServidor(
    opcionesDesarrollo({
      ...(conEditor ? { construccion: join(RAIZ, "dist-editor") } : {}),
      registro: process.argv.includes("--registro"),
      ...(firmar === undefined ? {} : { firmar }),
      ...(kbPorOmision === undefined ? {} : { kbPorOmision }),
    }),
  );
  servidor.listen(puertoLector(), "127.0.0.1", () => {
    console.log(`lector: ${origenLector()}/_/`);
    if (conEditor) console.log(`editor: ${origenLector()}/_/editor/<kb>/`);
  });
}
