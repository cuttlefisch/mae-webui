// SPDX-License-Identifier: GPL-3.0-or-later
// El sandbox en local (ADR-0018), para verlo antes de decidir dónde se despliega: la KB que se
// sembró (MAE_WEB_SIEMBRA_KB), leída por el almacén y servida por el servicio de lectura, y el
// editor (Vite) para editarla como editor-a. Corre dentro del entorno de las pruebas, que siembra la
// KB y la quita al terminar:
//
//   MAE_WEB_SIEMBRA_ORG=1 MAE_WEB_SIEMBRA_REPO=<repositorio de org> MAE_WEB_SIEMBRA_KB=sandbox \
//     scripts/entorno.sh pruebas node desarrollo/sandbox-local.ts
//
// Solo en 127.0.0.1. Sigue hasta Ctrl-C (o MAE_WEB_SANDBOX_MINUTOS); con el demonio se va todo lo
// escrito: nada dura, como en el sandbox de verdad.
//   MAE_WEB_PUERTO_LECTURA  el puerto del servicio de lectura (por omisión 8473)
//   MAE_WEB_PUERTO          el de Vite, el editor (por omisión 5179)
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { AccesoFijo } from "../src/servicio/acceso.ts";
import { crearServicio } from "../src/servicio/servidor.ts";
import { RAIZ } from "./entorno.ts";

const kb = process.env["MAE_WEB_SIEMBRA_KB"];
if (!kb) {
  console.error("falta MAE_WEB_SIEMBRA_KB (la KB que sembró el entorno)");
  process.exit(2);
}
const puertoLectura = Number(process.env["MAE_WEB_PUERTO_LECTURA"] ?? "8473");
const puertoVite = process.env["MAE_WEB_PUERTO"] ?? "5179";
const minutos = Number(process.env["MAE_WEB_SANDBOX_MINUTOS"] ?? "0");
const dir = join(RAIZ, ".cache", "sandbox-local", kb);
mkdirSync(dir, { recursive: true });

const hijos: ChildProcess[] = [];
function lanzar(orden: string, args: string[], env: Record<string, string>): ChildProcess {
  const h = spawn(orden, args, {
    cwd: RAIZ,
    env: { ...process.env, ...env },
    stdio: ["pipe", "inherit", "inherit"],
  });
  hijos.push(h);
  return h;
}
function terminar(codigo: number): never {
  for (const h of hijos) h.kill("SIGTERM");
  process.exit(codigo);
}
process.on("SIGINT", () => terminar(0));
process.on("SIGTERM", () => terminar(0));

// El almacén: sondea la KB como el lector y la deja en `dir` (atado: sale si salimos).
lanzar("node", ["desarrollo/lector.ts"], {
  MAE_WEB_KB_DEMO: kb,
  MAE_WEB_DIR_LECTOR: dir,
  MAE_WEB_LECTOR_ATADO: "1",
  MAE_WEB_SONDEO_MS: "1000",
});
// El editor, con «Ver» hacia el servicio de lectura.
const lector = `http://127.0.0.1:${String(puertoLectura)}`;
lanzar("npx", ["--no-install", "vite", "--port", puertoVite, "--strictPort"], {
  MAE_WEB_LECTOR_URL: lector,
});
// «Editar» en el lector: el índice del editor, o el editor del nodo, como editor-a.
const editorBase = `http://127.0.0.1:${puertoVite}/src/editor`;
const editar = (k: string, id?: string): string => {
  const q = new URLSearchParams({
    editor: "editor-a",
    kb: k,
    ...(id === undefined ? {} : { nodo: id }),
  });
  return `${editorBase}/${id === undefined ? "indice" : "editor"}.html?${q.toString()}`;
};

// La primera pasada del almacén, antes de servir.
for (let i = 0; i < 120 && !existsSync(join(dir, "estado.json")); i++)
  await new Promise((r) => setTimeout(r, 500));
if (!existsSync(join(dir, "estado.json"))) {
  console.error("el almacén no acabó su primera pasada en 60 s");
  terminar(1);
}

const servicio = crearServicio({
  autorizador: new AccesoFijo(new Map([[kb, dir]]), [kb]),
  editar,
  sesionDe: () => ({ principal: "local" }),
});
servicio.listen(puertoLectura, "127.0.0.1", () => {
  const q = new URLSearchParams({ editor: "editor-a", kb }).toString();
  console.log(`sandbox local, KB ${kb}:`);
  console.log(
    `  leer:   http://127.0.0.1:${String(puertoLectura)}/${encodeURIComponent(kb)}/hub%3Astart-here`,
  );
  console.log(`  editar: http://127.0.0.1:${puertoVite}/src/editor/indice.html?${q}`);
  console.log("  Ctrl-C para pararlo (con el demonio se va todo lo escrito)");
});
if (minutos > 0) setTimeout(() => terminar(0), minutos * 60_000);
