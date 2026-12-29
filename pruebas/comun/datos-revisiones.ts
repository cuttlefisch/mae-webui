// SPDX-License-Identifier: GPL-3.0-or-later
// Los ejemplos de la API de revisión de MAE (pruebas/datos/revisiones/, copiados byte a byte; su
// PROCEDENCIA dice de dónde), para las pruebas del editor y del servidor.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const DIR_REVISIONES = join(import.meta.dirname, "..", "datos", "revisiones");

type Obj = Record<string, unknown>;

/** Un ejemplo de un método: su petición y su respuesta (un resultado o una negativa). */
export interface Ejemplo {
  fichero: string;
  nombre: string;
  method: string;
  request: Obj;
  response: Obj;
}

/** Cada fichero .json, leído. */
export function ficherosRevision(): Map<string, Obj> {
  const m = new Map<string, Obj>();
  for (const f of readdirSync(DIR_REVISIONES).sort())
    if (f.endsWith(".json"))
      m.set(f, JSON.parse(readFileSync(join(DIR_REVISIONES, f), "utf8")) as Obj);
  return m;
}

/**
 * Los ejemplos JSON-RPC (examples y refusals) de todos los ficheros que los tienen: los de kb/review.*
 * y el de kb/query.get con `revision` (query_get_revision.json).
 */
export function ejemplosRpc(): Ejemplo[] {
  const r: Ejemplo[] = [];
  for (const [fichero, f] of ficherosRevision()) {
    if (typeof f["method"] !== "string") continue;
    for (const clave of ["examples", "refusals"] as const) {
      const lista = f[clave];
      if (!Array.isArray(lista)) continue;
      for (const e of lista as Obj[])
        r.push({
          fichero,
          nombre: String(e["name"] ?? e["case"]),
          method: f["method"],
          request: e["request"] as Obj,
          response: e["response"] as Obj,
        });
    }
  }
  return r;
}

/** Todos los kind de negativa que traen los ejemplos (JSON-RPC, la ruta de blobs y la CLI). */
export function tiposDeLosEjemplos(): Set<string> {
  const tipos = new Set<string>();
  const f = ficherosRevision();
  for (const e of ejemplosRpc()) {
    const err = e.response["error"] as Obj | undefined;
    const k = (err?.["data"] as Obj | undefined)?.["kind"];
    if (typeof k === "string") tipos.add(k);
  }
  for (const n of ["other_surface_refusals.json"]) {
    for (const e of (f.get(n)?.["refusals"] ?? []) as Obj[]) {
      const k = (((e["response"] as Obj)["error"] as Obj)["data"] as Obj)["kind"];
      if (typeof k === "string") tipos.add(k);
    }
  }
  for (const e of (f.get("blob_upload.json")?.["refusals"] ?? []) as Obj[]) {
    const k = ((e["response"] as Obj)["body"] as Obj)["kind"];
    if (typeof k === "string") tipos.add(k);
  }
  for (const e of (f.get("cli_import.json")?.["refusals"] ?? []) as Obj[]) {
    const k = ((e["output"] as Obj)["error"] as Obj)["kind"];
    if (typeof k === "string") tipos.add(k);
  }
  // Subir un PDF a una KB de solo lectura: el ejemplo es de kb-writers/, no de review-api/.
  const subida = JSON.parse(
    readFileSync(
      join(import.meta.dirname, "..", "datos", "kb-writers", "upload_read_only.json"),
      "utf8",
    ),
  ) as Record<string, Obj | undefined>;
  for (const quien of ["editor_upload", "approver_upload"]) {
    const k = subida[quien]?.["kind"];
    if (typeof k === "string") tipos.add(k);
  }
  return tipos;
}
