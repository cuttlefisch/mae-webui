// SPDX-License-Identifier: GPL-3.0-or-later
// El editor servido por el servidor (src/servicio/bff/estaticos.ts): sus dos páginas en las rutas del
// editor (ADR-0020) y lo demás de la construcción por su ruta exacta, con su tipo, la CSP del editor y la
// caché que les toca; y un arranque que no sigue si la construcción trae algo que no se sirve.
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, request, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fc from "fast-check";
import { leerRuta, rutaDe } from "../../src/editor/rutas.ts";
import {
  CSP_CARCASA,
  CSP_EDITOR,
  crearEstaticos,
  leerConstruccion,
  PAGINA_CARCASA,
  PAGINA_CLAVE,
  paginaDelEditor,
  rutaDelEditor,
} from "../../src/servicio/bff/estaticos.ts";
import { veces } from "../comun/casos.ts";

const PAGINA = "<!doctype html><title>carcasa</title>";
const CLAVE = "<!doctype html><title>clave</title>";
const PREPINTADO = "(function () {})();";
const GUION = "export const a = 1;";

/** Una construcción de mentira en una carpeta nueva; `extra` añade ficheros (ruta → texto). */
function construccion(extra: Record<string, string> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), "mae-web-estaticos-"));
  const ficheros: Record<string, string> = {
    "src/editor/app.html": PAGINA,
    "src/editor/clave.html": CLAVE,
    "prepaint.js": PREPINTADO,
    "assets/indice-Dxlb8-0B.js": GUION,
    "assets/estilo-CaaX3Lzt.css": "a{}",
    "assets/mae_org_wasm-DGrdqGbu.wasm": "\0asm",
    ...extra,
  };
  for (const [ruta, texto] of Object.entries(ficheros)) {
    mkdirSync(join(dir, ruta, ".."), { recursive: true });
    writeFileSync(join(dir, ruta), texto);
  }
  return dir;
}

let dir: string;
let servidor: Server;
let puerto = 0;
beforeAll(async () => {
  dir = construccion();
  const e = crearEstaticos(dir);
  servidor = createServer((req, res) => {
    if (!e.atender(req, res)) {
      res.writeHead(418);
      res.end();
    }
  });
  await new Promise<void>((ok) => servidor.listen(0, "127.0.0.1", ok));
  puerto = (servidor.address() as AddressInfo).port;
});
afterAll(async () => {
  await new Promise((ok) => servidor.close(ok));
  rmSync(dir, { recursive: true, force: true });
});

function pedir(
  ruta: string,
  metodo = "GET",
): Promise<{ estado: number; h: IncomingHttpHeaders; cuerpo: string }> {
  return new Promise((ok, mal) => {
    const q = request({ host: "127.0.0.1", port: puerto, path: ruta, method: metodo }, (r) => {
      const partes: Buffer[] = [];
      r.on("data", (b: Buffer) => partes.push(b));
      r.on("end", () => {
        ok({ estado: r.statusCode ?? 0, h: r.headers, cuerpo: Buffer.concat(partes).toString() });
      });
    });
    q.on("error", mal);
    q.end();
  });
}

describe("lo que sirve", () => {
  it("la carcasa en las rutas de sus vistas, la página de la clave en la suya, y lo demás por su ruta exacta (con la consulta que sea), con su tipo, nosniff y la CSP del editor", async () => {
    for (const [ruta, tipo, cuerpo] of [
      ["/_/editor/demo/?editor=a", "text/html; charset=utf-8", PAGINA],
      ["/_/editor/demo/nodo/n1", "text/html; charset=utf-8", PAGINA],
      ["/_/editor/demo/nodo/a%2Fb%3Fc%23d", "text/html; charset=utf-8", PAGINA],
      ["/_/editor/demo/nodo/clave", "text/html; charset=utf-8", PAGINA],
      ["/_/editor/demo/revisiones", "text/html; charset=utf-8", PAGINA],
      ["/_/editor/demo/clave?editor=b", "text/html; charset=utf-8", CLAVE],
      ["/prepaint.js", "text/javascript; charset=utf-8", PREPINTADO],
      ["/assets/indice-Dxlb8-0B.js", "text/javascript; charset=utf-8", GUION],
      ["/assets/estilo-CaaX3Lzt.css", "text/css; charset=utf-8", "a{}"],
      ["/assets/mae_org_wasm-DGrdqGbu.wasm", "application/wasm", "\0asm"],
    ] as const) {
      const r = await pedir(ruta);
      expect(r.estado, ruta).toBe(200);
      expect(r.h["content-type"], ruta).toBe(tipo);
      expect(r.cuerpo, ruta).toBe(cuerpo);
      // La de Lit, solo en la carcasa (la única que lo carga); en la clave y en lo demás, no.
      expect(r.h["content-security-policy"], ruta).toBe(
        cuerpo === PAGINA ? CSP_CARCASA : CSP_EDITOR,
      );
      expect(r.h["x-content-type-options"], ruta).toBe("nosniff");
      expect(r.h["referrer-policy"], ruta).toBe("no-referrer");
      expect(r.h["cross-origin-resource-policy"], ruta).toBe("same-origin");
    }
  });

  it("lo de /assets/ (con su huella), inmutable; una página, que se vuelva a pedir", async () => {
    expect((await pedir("/assets/indice-Dxlb8-0B.js")).h["cache-control"]).toBe(
      "public, max-age=31536000, immutable",
    );
    expect((await pedir("/_/editor/demo/")).h["cache-control"]).toBe("no-cache");
    expect((await pedir("/prepaint.js")).h["cache-control"]).toBe("no-cache");
  });

  it("la CSP: solo lo propio, WebAssembly sin eval, ningún marco, formularios solo al propio origen", () => {
    const d = new Map(
      CSP_EDITOR.split("; ").map((x) => [x.split(" ")[0], x.split(" ").slice(1).join(" ")]),
    );
    expect(Object.fromEntries(d)).toEqual({
      "default-src": "'none'",
      "script-src": "'self' 'wasm-unsafe-eval'",
      "worker-src": "'self'",
      "connect-src": "'self'",
      "style-src": "'self' 'unsafe-inline'",
      "img-src": "'self'",
      "base-uri": "'none'",
      "form-action": "'self'",
      "frame-ancestors": "'none'",
      // Trusted Types (ADR-0017, enmienda del 2026-11-21): solo las políticas del editor.
      "require-trusted-types-for": "'script'",
      "trusted-types": "default mae-web-vista-previa",
    });
    // La carcasa: la misma, más la política de Lit (Web Awesome), sin 'allow-duplicates'.
    expect(CSP_CARCASA).toBe(`${CSP_EDITOR} lit-html`);
  });

  it("HEAD: las cabeceras, sin cuerpo; otro método: 405", async () => {
    const h = await pedir("/_/editor/demo/", "HEAD");
    expect(h.estado).toBe(200);
    expect(h.h["content-length"]).toBe(String(Buffer.byteLength(PAGINA)));
    expect(h.cuerpo).toBe("");
    for (const m of ["POST", "PUT", "DELETE", "OPTIONS"]) {
      const r = await pedir("/_/editor/demo/nodo/n1", m);
      expect(r.estado, m).toBe(405);
      expect(r.h["allow"], m).toBe("GET, HEAD");
      expect(r.cuerpo, m).toBe("");
    }
  });

  it("lo que no es una ruta del editor ni una ruta exacta de la construcción no es suyo (pasa a lo demás del servidor)", async () => {
    for (const ruta of [
      "/",
      "/_/",
      "/_/editor",
      "/_/editor/",
      "/_/editor/demo",
      "/_/editor/Demo/",
      "/_/editor/demo./",
      "/_/editor/demo//",
      "/_/editor/demo/otra",
      "/_/editor/demo/clave/",
      "/_/editor/demo/revisiones/",
      "/_/editor/demo/nodo",
      "/_/editor/demo/nodo/",
      "/_/editor/demo/nodo/a/b",
      "/_/editor/demo/nodo/%E0%A4%A",
      // Las páginas, solo en las rutas del editor: nunca en la suya.
      "/src/editor/app.html",
      "/src/editor/clave.html",
      "/src/editor/",
      "/assets/",
      "/prepaint.js/",
      "/./prepaint.js",
      "/PREPAINT.js",
      "/prepaint.js%3F",
    ]) {
      expect((await pedir(ruta)).estado, ruta).toBe(418);
    }
    // Sin la barra del principio ni siquiera llega: Node la rechaza antes (400).
    expect((await pedir("_/editor/demo/")).estado).not.toBe(200);
  });

  it("propiedad: la página que da el servidor a una ruta es la de la vista que lee el editor (src/editor/rutas.ts)", () => {
    const tramo = fc.oneof(
      fc.constantFrom("nodo", "clave", "revisiones", "demo", "Demo", "", "%2F", "%", "a%20b", "."),
      fc.string({ maxLength: 6 }).map(encodeURIComponent),
      fc.string({ maxLength: 4, unit: "binary" }),
    );
    fc.assert(
      fc.property(fc.array(tramo, { maxLength: 5 }), (tramos) => {
        const ruta = `/_/editor/${tramos.join("/")}`;
        const vista = leerRuta(ruta);
        const pagina = paginaDelEditor(ruta);
        const esperada =
          vista === null ? null : vista.vista === "clave" ? PAGINA_CLAVE : PAGINA_CARCASA;
        expect(pagina, ruta).toBe(esperada);
      }),
      { numRuns: veces(2000) },
    );
  });
});

describe("la forma canónica de una ruta del editor (la vuelta al entrar)", () => {
  it("propiedad: es la que arma el editor (rutaDe de lo que lee leerRuta), y null donde él no lee nada", () => {
    const tramo = fc.oneof(
      fc.constantFrom("nodo", "clave", "revisiones", "demo", "", "%2F", "%61", "a%20b", ".", "%2e"),
      fc.string({ maxLength: 6 }).map(encodeURIComponent),
      fc.string({ maxLength: 4, unit: "binary" }),
    );
    fc.assert(
      fc.property(fc.array(tramo, { maxLength: 5 }), (tramos) => {
        const ruta = `/_/editor/${tramos.join("/")}`;
        const vista = leerRuta(ruta);
        expect(rutaDelEditor(ruta), ruta).toBe(vista === null ? null : rutaDe(vista));
      }),
      { numRuns: veces(2000) },
    );
  });
});

describe("al arrancar", () => {
  it("lee toda la construcción", () => {
    const d = construccion();
    try {
      expect([...leerConstruccion(d).keys()].sort()).toEqual([
        "/assets/estilo-CaaX3Lzt.css",
        "/assets/indice-Dxlb8-0B.js",
        "/assets/mae_org_wasm-DGrdqGbu.wasm",
        "/prepaint.js",
        "/src/editor/app.html",
        "/src/editor/clave.html",
      ]);
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });

  it("no sigue con un tipo que no se sirve, un nombre raro, un enlace simbólico o sin ninguna página", () => {
    for (const [extra, motivo] of [
      [{ "assets/indice.js.map": "{}" }, /tipo/],
      [{ "assets/sin-extension": "x" }, /tipo/],
      [{ "assets/.oculto.js": "x" }, /nombre/],
      [{ "assets/con espacio.js": "x" }, /nombre/],
    ] as const) {
      const d = construccion(extra);
      try {
        expect(() => leerConstruccion(d), JSON.stringify(extra)).toThrow(motivo);
      } finally {
        rmSync(d, { recursive: true, force: true });
      }
    }
    const d = construccion();
    try {
      symlinkSync("/etc/hostname", join(d, "assets", "fuera.js"));
      expect(() => leerConstruccion(d)).toThrow(/enlace/);
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
    const vacia = mkdtempSync(join(tmpdir(), "mae-web-estaticos-"));
    try {
      mkdirSync(join(vacia, "assets"));
      writeFileSync(join(vacia, "assets", "a.js"), GUION);
      expect(() => leerConstruccion(vacia)).toThrow(/ninguna página/);
    } finally {
      rmSync(vacia, { recursive: true, force: true });
    }
  });
});
