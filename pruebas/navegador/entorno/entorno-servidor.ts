// SPDX-License-Identifier: GPL-3.0-or-later
// El entorno como el desplegado, para las pruebas que entran con OIDC y para los flujos (ADR-0021):
// el editor construido (con la sesión del servidor), el demonio del lector (desarrollo/demonio-lector.ts)
// y el servidor (desarrollo/bff.ts, el mismo crearServidor que la imagen, con la construcción). Lo
// arranca una vez cada fichero de pruebas (beforeAll) y lo para al acabar (afterAll).
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { createWriteStream } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import {
  arrancarDemonioLector,
  type DemonioLector,
  type KbExtra,
} from "../../../desarrollo/demonio-lector.ts";
import { RAIZ } from "../../../desarrollo/entorno.ts";
import { carpetaDeRegistros } from "../../../desarrollo/registros-entorno.ts";

export interface EntornoServidor {
  demonio: DemonioLector;
  /** El registro de actividad del servidor (registro.ts), una línea JSON por evento. */
  registroServidor: string;
  /** Lo que escribe el demonio (demonio.log, la misma carpeta): sus líneas de kb/join, por ejemplo. */
  registroDemonio: string;
  cerrar: () => Promise<void>;
}

export interface OpcionesEntorno {
  /** El origen del servidor (el de las páginas): origenLector(). */
  origen: string;
  /** El tope de una sesión con token del proveedor en el demonio, en segundos (la renovación). */
  topeSesionS: number;
  /** Las KB en las que el editor firma cada edición (MAE_WEB_FIRMAR_KBS en un despliegue); «*», en todas. */
  firmar?: readonly string[] | "*";
  /** El demonio niega lo que no va firmado (require_signed_content_ops), como en un despliegue real. */
  firmaObligatoria?: boolean;
  /** Huellas editoras de KB_LECTOR de más, con su clave en quien las da (pruebas/flujos/clave-prueba.ts). */
  editoras?: readonly string[];
  /** Páginas org de más en la KB del lector (ruta → texto), como el mapa de las plantas del flujo 15. */
  paginas?: Record<string, string>;
  /** Otras KB del mismo demonio (el flujo 8): desarrollo/demonio-lector.ts, kbsExtra. */
  kbs?: readonly KbExtra[];
  /** La KB de las direcciones del sitio de antes (MAE_WEB_KB_POR_OMISION; antiguas.ts). */
  kbPorOmision?: string;
  /** Lectores por el claim del grupo al entrar (MAE #1294): kb-id → grupos. */
  lectoresPorClaim?: Readonly<Record<string, readonly string[]>>;
  /** El segundo factor de los actos controlados en el demonio (configuracionLector). */
  segundoFactor?: boolean;
}

/** Construye el editor, arranca el demonio del lector y el servidor; espera a que el servidor esté. */
export async function montarEntornoServidor(o: OpcionesEntorno): Promise<EntornoServidor> {
  execFileSync("npx", ["--no-install", "vite", "build", "--logLevel", "warn"], {
    cwd: RAIZ,
    env: {
      ...Object.fromEntries(
        Object.entries(process.env).filter(([k]) => !k.startsWith("MAE_WEB_OIDC_")),
      ),
      MAE_WEB_IDENTIDAD: "servidor",
    },
    stdio: ["ignore", "ignore", "inherit"],
  });
  // La salida del demonio y del servidor de este entorno, para cuando algo falla y no se repite.
  const registros = carpetaDeRegistros();
  console.log(`registros del entorno: ${registros}`);
  const demonio = await arrancarDemonioLector({
    registros,
    editor: {
      origen: o.origen,
      topeSesionS: o.topeSesionS,
      ...(o.editoras === undefined ? {} : { editoras: o.editoras }),
      ...(o.firmaObligatoria === true ? { firmaObligatoria: true } : {}),
    },
    ...(o.paginas === undefined ? {} : { paginasExtra: o.paginas }),
    ...(o.kbs === undefined ? {} : { kbsExtra: o.kbs }),
    ...(o.lectoresPorClaim === undefined ? {} : { lectoresPorClaim: o.lectoresPorClaim }),
    ...(o.segundoFactor === true ? { segundoFactor: true } : {}),
  });
  let servidor: ChildProcess | undefined;
  try {
    // Con el registro de actividad (a servidor.log): cada ticket y cada subida a /ws, con su estado.
    const argumentos = ["desarrollo/bff.ts", "--editor", "--registro"];
    if (o.firmar === "*") argumentos.push("--firmar=*");
    else if (o.firmar !== undefined && o.firmar.length > 0)
      argumentos.push(`--firmar=${o.firmar.join(",")}`);
    if (o.kbPorOmision !== undefined) argumentos.push(`--kb-por-omision=${o.kbPorOmision}`);
    servidor = spawn(process.execPath, argumentos, {
      cwd: RAIZ,
      env: { ...process.env, NODE_EXTRA_CA_CERTS: demonio.ca },
      stdio: ["ignore", "pipe", "inherit"],
    });
    const h = servidor;
    await new Promise<void>((bien, mal) => {
      h.once("exit", (c) => {
        mal(new Error(`el servidor salió (${String(c)})`));
      });
      if (!h.stdout) {
        mal(new Error("sin salida del servidor"));
        return;
      }
      // Todo lo que escribe (el registro de actividad, sin secretos: registro.ts), a servidor.log.
      const fichero = createWriteStream(join(registros, "servidor.log"), {
        flags: "a",
        mode: 0o600,
      });
      h.once("exit", () => fichero.end());
      createInterface({ input: h.stdout }).on("line", (l) => {
        fichero.write(`${l}\n`);
        if (l.startsWith("editor: ")) bien();
      });
    });
  } catch (e) {
    servidor?.kill("SIGTERM");
    await demonio.cerrar();
    throw e;
  }
  const h = servidor;
  return {
    demonio,
    registroServidor: join(registros, "servidor.log"),
    registroDemonio: join(registros, "demonio.log"),
    cerrar: async () => {
      if (h.exitCode === null) {
        await new Promise<void>((bien) => {
          h.once("exit", () => {
            bien();
          });
          h.kill("SIGTERM");
        });
      }
      await demonio.cerrar();
    },
  };
}
