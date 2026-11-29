// SPDX-License-Identifier: GPL-3.0-or-later
// El entorno como el desplegado, para las pruebas que entran con OIDC y para los flujos (ADR-0021):
// el editor construido (con la sesión del servidor), el demonio del lector (desarrollo/demonio-lector.ts)
// y el servidor (desarrollo/bff.ts, el mismo crearServidor que la imagen, con la construcción). Lo
// arranca una vez cada fichero de pruebas (beforeAll) y lo para al acabar (afterAll).
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import { arrancarDemonioLector, type DemonioLector } from "../../../desarrollo/demonio-lector.ts";
import { RAIZ } from "../../../desarrollo/entorno.ts";

export interface EntornoServidor {
  demonio: DemonioLector;
  cerrar: () => Promise<void>;
}

export interface OpcionesEntorno {
  /** El origen del servidor (el de las páginas): origenLector(). */
  origen: string;
  /** El tope de una sesión con token del proveedor en el demonio, en segundos (la renovación). */
  topeSesionS: number;
  /** Las KB en las que el editor firma cada edición (MAE_WEB_FIRMAR_KBS en producción). */
  firmar?: readonly string[];
  /** Huellas editoras de KB_LECTOR de más, con su clave en quien las da (pruebas/flujos/clave-prueba.ts). */
  editoras?: readonly string[];
  /** Páginas org de más en la KB del lector (ruta → texto), como el mapa de las plantas del flujo 15. */
  paginas?: Record<string, string>;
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
  const demonio = await arrancarDemonioLector({
    editor: {
      origen: o.origen,
      topeSesionS: o.topeSesionS,
      ...(o.editoras === undefined ? {} : { editoras: o.editoras }),
    },
    ...(o.paginas === undefined ? {} : { paginasExtra: o.paginas }),
  });
  let servidor: ChildProcess | undefined;
  try {
    const argumentos = ["desarrollo/bff.ts", "--editor"];
    if (o.firmar !== undefined && o.firmar.length > 0)
      argumentos.push(`--firmar=${o.firmar.join(",")}`);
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
      createInterface({ input: h.stdout }).on("line", (l) => {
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
