// SPDX-License-Identifier: GPL-3.0-or-later
// vendor/mae-floors-v2 (la vista de las plantas de MAE en 3D) es una copia byte a byte de su dist/ en su
// commit: cada fichero tiene su huella en PROCEDENCIA.org y no hay ninguno sin ella. Un arreglo hecho
// aquí, a mano, cae aquí: se pide a MAE y se vuelve a copiar.
//
// Y lo que el editor no admite de un módulo de fuera (corre bajo Trusted Types y una CSP estricta):
// HTML de un texto, código de un texto, trabajadores, URL blob: o data: como recurso, ni peticiones.
// Si una copia nueva trae alguno, esto falla y se mira con MAE; no se añade una excepción aquí.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const DIR = fileURLToPath(new URL("../../vendor/mae-floors-v2/", import.meta.url));
/** Lo que es nuestro (la procedencia, el fijado), sin huella. */
const PROPIOS = new Set(["PROCEDENCIA.org", "fijado.env"]);

function ficheros(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? ficheros(join(dir, e.name)) : [relative(DIR, join(dir, e.name))],
  );
}

const huellas = new Map(
  [
    ...readFileSync(join(DIR, "PROCEDENCIA.org"), "utf8").matchAll(
      /^- =(\S+)= =([0-9a-f]{64})=$/gm,
    ),
  ].map((m) => [m[1] ?? "", m[2] ?? ""]),
);

/**
 * Lo que no puede llevar floors.js: cada uno, con su porqué. Las URL data: como recurso son una cadena
 * que empieza por «data:» (entre comillas o en un url(…)); «data:» como clave de un objeto ({data: …})
 * no es una URL.
 */
const PROHIBIDOS: readonly { que: string; patron: RegExp }[] = [
  { que: "innerHTML (HTML de un texto)", patron: /innerHTML/ },
  { que: "outerHTML (HTML de un texto)", patron: /outerHTML/ },
  { que: "insertAdjacentHTML (HTML de un texto)", patron: /insertAdjacentHTML/ },
  { que: "createContextualFragment (HTML de un texto)", patron: /createContextualFragment/ },
  { que: "document.write", patron: /document\s*\.\s*write/ },
  { que: "new Function (código de un texto)", patron: /new\s+Function\b/ },
  { que: "eval( (código de un texto)", patron: /\beval\s*\(/ },
  { que: "new Worker", patron: /new\s+Worker\b/ },
  { que: "una URL blob:", patron: /blob:/ },
  { que: "una URL data: como recurso", patron: /["'`]\s*data:|url\(\s*["']?data:/i },
  { que: "fetch( (una petición)", patron: /\bfetch\s*\(/ },
  // «Ni peticiones» no es solo fetch: también las demás formas de pedir o recibir.
  { que: "XMLHttpRequest (una petición)", patron: /XMLHttpRequest/ },
  { que: "WebSocket (una conexión)", patron: /WebSocket/ },
  { que: "EventSource (una conexión)", patron: /EventSource/ },
  { que: "sendBeacon (una petición)", patron: /sendBeacon/ },
  { que: "SharedWorker", patron: /SharedWorker/ },
  { que: "import( dinámico (código de otro sitio)", patron: /\bimport\s*\(/ },
  { que: "postMessage (mensajes de otra ventana)", patron: /postMessage/ },
  { que: "createObjectURL (una URL de un blob)", patron: /createObjectURL/ },
  { que: "DOMParser (HTML de un texto)", patron: /DOMParser/ },
  { que: "new Image (una imagen pedida)", patron: /new\s+Image\b/ },
];

/** Dónde aparece cada prohibido en `fuente`, con lo de alrededor (para decirlo, no para admitirlo). */
function prohibidosEn(fuente: string): string[] {
  return PROHIBIDOS.flatMap(({ que, patron }) => {
    const g = new RegExp(patron.source, `${patron.flags.replace("g", "")}g`);
    return [...fuente.matchAll(g)].map((m) => {
      const i = m.index;
      return `${que}: …${fuente.slice(Math.max(0, i - 60), i + 60)}…`;
    });
  });
}

describe("vendor/mae-floors-v2", () => {
  it("cada fichero copiado tiene su huella, y es la suya", () => {
    const copiados = ficheros(DIR).filter((f) => !PROPIOS.has(f));
    expect(copiados.length).toBeGreaterThan(0);
    expect([...huellas.keys()].sort()).toEqual(copiados.sort());
    for (const f of copiados) {
      const h = createHash("sha256")
        .update(readFileSync(join(DIR, f)))
        .digest("hex");
      expect(h, f).toBe(huellas.get(f));
    }
  });

  it("fija un commit entero de MAE, su repositorio y su ruta (sin una URL)", () => {
    const fijado = readFileSync(join(DIR, "fijado.env"), "utf8");
    expect(fijado).toMatch(/^COMMIT=[0-9a-f]{40}$/m);
    expect(fijado).toMatch(/^REPOSITORIO=\S+/m);
    expect(fijado).toMatch(/^RUTA=\S+/m);
    expect(fijado).not.toMatch(/https?:\/\/|@[\w.-]+:/);
  });

  it("lleva lo que floors.d.ts reexporta (sus tipos), y el módulo, su hoja y sus licencias", () => {
    for (const f of [
      "floors.js",
      "floors.d.ts",
      "floors.css",
      "THIRD_PARTY.md",
      "LICENSE",
      "types/stack/index.d.ts",
    ])
      expect(huellas.has(f), f).toBe(true);
    expect(readFileSync(join(DIR, "floors.d.ts"), "utf8")).toContain("./types/stack/index");
  });

  it("floors.js no lleva HTML de un texto, código de un texto, trabajadores, blob:/data: ni peticiones", () => {
    expect(prohibidosEn(readFileSync(join(DIR, "floors.js"), "utf8"))).toEqual([]);
  });

  it("el barrido ve cada prohibido (y no la clave «data:» de un objeto)", () => {
    const muestras = [
      "e.innerHTML=x",
      "e.outerHTML=x",
      "e.insertAdjacentHTML('beforeend',x)",
      "r.createContextualFragment(x)",
      "document.write(x)",
      "new Function('a',b)",
      "eval(x)",
      "new Worker(u)",
      'u="blob:abc"',
      'i.src="data:image/png;base64,AA"',
      "background:url(data:image/png;base64,AA)",
      "fetch(u)",
      "new XMLHttpRequest()",
      "new WebSocket(u)",
      "new EventSource(u)",
      "navigator.sendBeacon(u,d)",
      "new SharedWorker(u)",
      "import(u)",
      "w.postMessage(m,'*')",
      "URL.createObjectURL(b)",
      "new DOMParser()",
      "new Image()",
    ];
    for (const m of muestras) expect(prohibidosEn(m), m).toHaveLength(1);
    expect(prohibidosEn("return{data:t,width:1}; /^data:/i.test(e.src); refetch;")).toEqual([]);
  });
});
