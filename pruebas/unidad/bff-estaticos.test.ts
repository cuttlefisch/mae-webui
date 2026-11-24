// SPDX-License-Identifier: GPL-3.0-or-later
// El editor servido por el servidor (src/servicio/bff/estaticos.ts): solo los ficheros de la
// construcción, por su ruta exacta, con su tipo, la CSP del editor y la caché que les toca; y un
// arranque que no sigue si la construcción trae algo que no se sirve.
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, request, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CSP_EDITOR, crearEstaticos, leerConstruccion } from "../../src/servicio/bff/estaticos.ts";

const PAGINA = "<!doctype html><title>índice</title>";
const GUION = "export const a = 1;";

/** Una construcción de mentira en una carpeta nueva; `extra` añade ficheros (ruta → texto). */
function construccion(extra: Record<string, string> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), "mae-web-estaticos-"));
  const ficheros: Record<string, string> = {
    "src/editor/indice.html": PAGINA,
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
  it("cada fichero, por su ruta exacta (con la consulta que sea), con su tipo, nosniff y la CSP del editor", async () => {
    for (const [ruta, tipo, cuerpo] of [
      ["/src/editor/indice.html?editor=a&kb=demo", "text/html; charset=utf-8", PAGINA],
      ["/assets/indice-Dxlb8-0B.js", "text/javascript; charset=utf-8", GUION],
      ["/assets/estilo-CaaX3Lzt.css", "text/css; charset=utf-8", "a{}"],
      ["/assets/mae_org_wasm-DGrdqGbu.wasm", "application/wasm", "\0asm"],
    ] as const) {
      const r = await pedir(ruta);
      expect(r.estado, ruta).toBe(200);
      expect(r.h["content-type"], ruta).toBe(tipo);
      expect(r.cuerpo, ruta).toBe(cuerpo);
      expect(r.h["content-security-policy"], ruta).toBe(CSP_EDITOR);
      expect(r.h["x-content-type-options"], ruta).toBe("nosniff");
      expect(r.h["referrer-policy"], ruta).toBe("no-referrer");
      expect(r.h["cross-origin-resource-policy"], ruta).toBe("same-origin");
    }
  });

  it("lo de /assets/ (con su huella), inmutable; una página, que se vuelva a pedir", async () => {
    expect((await pedir("/assets/indice-Dxlb8-0B.js")).h["cache-control"]).toBe(
      "public, max-age=31536000, immutable",
    );
    expect((await pedir("/src/editor/indice.html")).h["cache-control"]).toBe("no-cache");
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
    });
  });

  it("HEAD: las cabeceras, sin cuerpo; otro método: 405", async () => {
    const h = await pedir("/src/editor/indice.html", "HEAD");
    expect(h.estado).toBe(200);
    expect(h.h["content-length"]).toBe(String(Buffer.byteLength(PAGINA)));
    expect(h.cuerpo).toBe("");
    for (const m of ["POST", "PUT", "DELETE", "OPTIONS"]) {
      const r = await pedir("/src/editor/indice.html", m);
      expect(r.estado, m).toBe(405);
      expect(r.h["allow"], m).toBe("GET, HEAD");
      expect(r.cuerpo, m).toBe("");
    }
  });

  it("lo que no es una ruta exacta de la construcción no es suyo (pasa a lo demás del servidor)", async () => {
    for (const ruta of [
      "/",
      "/src/editor/",
      "/src/editor",
      "/assets/",
      "/src/editor/indice.html/",
      "/src/editor/./indice.html",
      "/src/editor/../editor/indice.html",
      "/src//editor/indice.html",
      "/src/editor/%69ndice.html",
      "/SRC/editor/indice.html",
      "/src/editor/indice.HTML",
      "/src/editor/otra.html",
      "/src/editor/indice.html%3F",
    ]) {
      expect((await pedir(ruta)).estado, ruta).toBe(418);
    }
    // Sin la barra del principio ni siquiera llega: Node la rechaza antes (400).
    expect((await pedir("src/editor/indice.html")).estado).not.toBe(200);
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
        "/src/editor/indice.html",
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
