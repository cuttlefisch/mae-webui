// SPDX-License-Identifier: GPL-3.0-or-later
// El almacén de lectura del entorno de desarrollo: sondea la KB como el lector (solo lee) y
// la deja en .cache/lector/<kb>/ (paginas/ e indice.json). Uso: node desarrollo/lector.ts
// [--una-vez]. MAE_WEB_SONDEO_MS (por omisión 1000) es la espera entre pasadas. Con --una-vez sale
// con 1 si la pasada falló (los nodos con error los dice el índice). estado.json dice cuándo acabó la
// última pasada completa: si se para (una conexión colgada), se ve ahí.
// Con MAE_WEB_LECTOR_ATADO=1 sale cuando se cierra su entrada estándar: así no queda huérfano si
// muere quien lo arrancó (desarrollo/medir-lector.ts), aunque muera con SIGKILL. Solo si se pide:
// lanzado con "&" desde un sh sin terminal, la entrada es /dev/null y se cerraría al momento.
import { join } from "node:path";
import { componer } from "../src/mae-org/componer.ts";
import { Almacen } from "../src/lector/almacen.ts";
import { COMPOSITOR } from "../src/lector/compositor.ts";
import { DestinoFicheros } from "../src/lector/destino-ficheros.ts";
import { FuenteMae } from "../src/lector/fuente-mae.ts";
import { cargarMaeOrgNode } from "../src/lector/mae-org-node.ts";
import { abrirComo, KB_DEMO, RAIZ } from "./entorno.ts";

const unaVez = process.argv.includes("--una-vez");
const espera = Number(process.env["MAE_WEB_SONDEO_MS"] ?? "1000");
if (!Number.isInteger(espera) || espera < 100) {
  console.error("MAE_WEB_SONDEO_MS tiene que ser un entero de 100 o más (milisegundos)");
  process.exit(2);
}
// Otro con MAE_WEB_DIR_LECTOR (las pruebas usan uno suyo: así no tocan el del entorno ni chocan).
const dir = process.env["MAE_WEB_DIR_LECTOR"] ?? join(RAIZ, ".cache", "lector", KB_DEMO);
if (process.env["MAE_WEB_LECTOR_ATADO"] === "1") {
  process.stdin.on("end", () => process.exit(0));
  process.stdin.on("error", () => process.exit(0));
  process.stdin.resume();
}
const maeOrg = await cargarMaeOrgNode();
const destino = new DestinoFicheros(dir);

let conexion = await abrirComo("lector");
let fallos = 0;
for (;;) {
  try {
    const almacen = new Almacen({
      fuente: new FuenteMae(conexion, KB_DEMO),
      destino,
      componer: (e) => componer(maeOrg, e),
      compositor: COMPOSITOR,
    });
    const r = await almacen.sincronizar();
    fallos = 0;
    if (r.compuestos || r.borrados || r.errores) {
      console.log(
        `${new Date().toISOString()} compuestas ${String(r.compuestos)}, borradas ${String(r.borrados)}, con error ${String(r.errores)}`,
      );
    }
    if (unaVez) {
      conexion.cerrar();
      process.exit(0);
    }
  } catch (e) {
    fallos++;
    console.error(
      `la pasada falló (${String(fallos)}): ${e instanceof Error ? e.message : String(e)}`,
    );
    if (unaVez) process.exit(1);
    // Una conexión caída se vuelve a abrir, con espera creciente (hasta 30 s).
    await new Promise((r) => setTimeout(r, Math.min(30_000, 1000 * 2 ** Math.min(fallos, 5))));
    try {
      conexion.cerrar();
      conexion = await abrirComo("lector");
    } catch {
      // Se intenta en la siguiente vuelta.
    }
    continue;
  }
  await new Promise((r) => setTimeout(r, espera));
}
