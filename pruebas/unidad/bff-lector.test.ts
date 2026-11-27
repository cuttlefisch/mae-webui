// SPDX-License-Identifier: GPL-3.0-or-later
// El lector a través del servidor (src/servicio/bff/lector.ts),
// contra un demonio de prueba que apunta cada petición que le llega: qué le llega (y qué no), qué
// cabeceras pasan, y que ninguna negativa dice si una página existe.
import { rutaDe } from "../../src/editor/rutas.ts";
import { request, createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { CSP_DEMONIO, DE_HOJA, DE_PAGINA } from "../../src/servicio/bff/cabeceras.ts";
import {
  crearLector,
  NO_EXISTE,
  noExisteConPista,
  paginaClaveDe,
  type SesionLector,
} from "../../src/servicio/bff/lector.ts";

const TOKEN = "token-de-prueba-de-la-persona";
const ENTRAR = "/_/entrar";
const SESION = "/_/";

interface Llegada {
  url: string;
  headers: IncomingHttpHeaders;
}
let llegadas: Llegada[] = [];
/** Lo que contesta el demonio de prueba a cada ruta (por omisión, su 404). */
let respuestas = new Map<
  string,
  { estado: number; cabeceras: Record<string, string>; cuerpo: string | Buffer }
>();
const NEGATIVA_DEL_DEMONIO = "<!doctype html><p>not found (daemon)</p>";

/** El demonio de prueba manda Content-Security-Policy dos veces. */
let demonioConCabeceraRepetida = false;
let demonio: Server;
let lector: Server;
let puerto = 0;
let sesion: SesionLector | null = { token: () => Promise.resolve(TOKEN) };

beforeAll(async () => {
  demonio = createServer((req, res) => {
    llegadas.push({ url: req.url ?? "", headers: req.headers });
    const r = respuestas.get(req.url ?? "") ?? {
      estado: 404,
      cabeceras: { ...DE_PAGINA, "Content-Type": "text/html" },
      cuerpo: NEGATIVA_DEL_DEMONIO,
    };
    const cabeceras = { ...r.cabeceras };
    if (demonioConCabeceraRepetida) {
      delete cabeceras["content-security-policy"];
      res.setHeader("Content-Security-Policy", [CSP_DEMONIO, CSP_DEMONIO]);
    }
    res.writeHead(r.estado, cabeceras);
    res.end(r.cuerpo);
  });
  await new Promise<void>((ok) => demonio.listen(0, "127.0.0.1", ok));
  const pd = (demonio.address() as AddressInfo).port;
  lector = crearLector({
    demonio: new URL(`http://127.0.0.1:${String(pd)}`),
    sesionDe: () => sesion,
    entrar: ENTRAR,
    sesion: SESION,
    plazoMs: 2000,
  });
  await new Promise<void>((ok) => lector.listen(0, "127.0.0.1", ok));
  puerto = (lector.address() as AddressInfo).port;
});
afterAll(async () => {
  await new Promise((ok) => lector.close(ok));
  await new Promise((ok) => demonio.close(ok));
});
beforeEach(() => {
  llegadas = [];
  respuestas = new Map();
  sesion = { token: () => Promise.resolve(TOKEN) };
});

/** Una petición con la ruta en crudo, tal cual (sin que un cliente la normalice). */
function pedir(
  ruta: string,
  metodo = "GET",
  headers: Record<string, string> = {},
): Promise<{ estado: number; headers: IncomingHttpHeaders; cuerpo: string }> {
  return new Promise((ok, mal) => {
    const q = request(
      { host: "127.0.0.1", port: puerto, path: ruta, method: metodo, headers },
      (res) => {
        const partes: Buffer[] = [];
        res.on("data", (p: Buffer) => partes.push(p));
        res.on("end", () => {
          ok({
            estado: res.statusCode ?? 0,
            headers: res.headers,
            cuerpo: Buffer.concat(partes).toString(),
          });
        });
      },
    );
    q.on("error", mal);
    q.end();
  });
}

const pagina = (
  cuerpo = "<!doctype html><main>la página</main>",
  extra: Record<string, string> = {},
) => ({
  estado: 200,
  cabeceras: { ...DE_PAGINA, "Content-Type": "text/html; charset=utf-8", ...extra },
  cuerpo,
});

/** Lo que dice una respuesta, sin lo que cambia de una a otra (la fecha, la conexión). */
/** La huella sin la Location: la de entrar lleva la página pedida como vuelta. */
function sinVuelta(h: ReturnType<typeof huella>) {
  const resto = { ...h.h };
  delete resto.location;
  return { ...h, h: resto };
}

function huella(r: { estado: number; headers: IncomingHttpHeaders; cuerpo: string }) {
  const h = { ...r.headers };
  delete h.date;
  delete h.connection;
  delete h["keep-alive"];
  return { estado: r.estado, h, cuerpo: r.cuerpo };
}

describe("lo que llega al demonio", () => {
  it("una página: su ruta, con el token de la persona y nada del navegador", async () => {
    respuestas.set("/kb/k/n", pagina());
    const r = await pedir("/kb/k/n?x=1", "GET", {
      Cookie: "__Host-s=abc",
      Origin: "https://otro.example",
    });
    expect(r.estado).toBe(200);
    expect(r.cuerpo).toBe("<!doctype html><main>la página</main>");
    expect(llegadas).toHaveLength(1);
    expect(llegadas[0]?.url).toBe("/kb/k/n");
    expect(llegadas[0]?.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(llegadas[0]?.headers.cookie).toBeUndefined();
    expect(llegadas[0]?.headers.origin).toBeUndefined();
  });
  it.each([
    ["/kb/k/a%2Fb", "/kb/k/a%2Fb"],
    ["/kb/k/a%2F..%2Fb", "/kb/k/a%2F..%2Fb"],
    ["/kb/k/a%3Fb%23c", "/kb/k/a%3Fb%23c"],
    ["/kb/k/a%252Fb", "/kb/k/a%252Fb"],
    ["/kb/k/a%5Cb", "/kb/k/a%5Cb"],
    ["/kb/k/a%E2%88%95b", "/kb/k/a%E2%88%95b"],
    ["/kb/k/%C3%B1and%C3%BA", "/kb/k/%C3%B1and%C3%BA"],
    ["/kb/k/tags/e%CC%81", "/kb/k/tags/e%CC%81"],
  ])("%s llega como un solo tramo: %s", async (ruta, llega) => {
    await pedir(ruta);
    expect(llegadas.map((l) => l.url)).toEqual([llega]);
  });
  it.each([
    "/kb/k/a/b",
    "/KB/k/n",
    "//kb/k/n",
    "/kb/k/n/",
    "/kb/k/%2e%2e",
    "/kb/k/..",
    "/kb/k",
    "/kb/k/index.json",
    "/kb/k/a%E2%80%AEb",
    "/kb/K/n",
    "/kb/k/%ff",
    "/admin",
    "/kb/k/n/../../admin",
  ])("%s no llega al demonio, y es la 404", async (ruta) => {
    const r = await pedir(ruta);
    expect(llegadas).toEqual([]);
    expect(r.estado).toBe(404);
    expect(r.cuerpo).toBe(NO_EXISTE);
  });
  it("un id de 513 bytes no llega, y es la 404", async () => {
    const r = await pedir(`/kb/k/${"%C3%A9".repeat(256)}a`);
    expect(llegadas).toEqual([]);
    expect(r.cuerpo).toBe(NO_EXISTE);
  });
  it("un id de 512 bytes, con letras de varios bytes, sí llega", async () => {
    await pedir(`/kb/k/${"%C3%A9".repeat(256)}`);
    expect(llegadas).toHaveLength(1);
  });
  it("la hoja de estilo, sin token ni cookie", async () => {
    respuestas.set("/site-assets/palette-0123456789abcdef.css", {
      estado: 200,
      cabeceras: { ...DE_HOJA, "Content-Type": "text/css" },
      cuerpo: ":root{}",
    });
    sesion = null;
    const r = await pedir("/site-assets/palette-0123456789abcdef.css", "GET", {
      Cookie: "__Host-s=abc",
    });
    expect(r.estado).toBe(200);
    expect(r.cuerpo).toBe(":root{}");
    expect(r.headers["content-type"]).toBe("text/css; charset=utf-8");
    expect(r.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
    expect(llegadas[0]?.headers.authorization).toBeUndefined();
    expect(llegadas[0]?.headers.cookie).toBeUndefined();
  });
  it("un recurso de un componente (MAE #1013): sin token ni cookie, con las cabeceras de un recurso", async () => {
    const hex = "0123456789abcdef0123456789abcdef";
    respuestas.set(`/site-assets/c-${hex}.js`, {
      estado: 200,
      cabeceras: { ...DE_HOJA, "Content-Type": "text/javascript; charset=utf-8" },
      cuerpo: "mae.site.register({id: 'x', init() {}});",
    });
    respuestas.set(`/site-assets/c-${hex}.css`, {
      estado: 200,
      cabeceras: { ...DE_HOJA, "Content-Type": "text/css; charset=utf-8" },
      cuerpo: ".x{}",
    });
    for (const [ext, tipo, cuerpo] of [
      ["js", "text/javascript; charset=utf-8", "mae.site.register({id: 'x', init() {}});"],
      ["css", "text/css; charset=utf-8", ".x{}"],
    ] as const) {
      // Con sesión también: el token no va nunca a un recurso.
      const r = await pedir(`/site-assets/c-${hex}.${ext}`, "GET", { Cookie: "__Host-s=abc" });
      expect(r.estado, ext).toBe(200);
      expect(r.cuerpo).toBe(cuerpo);
      expect(r.headers["content-type"]).toBe(tipo);
      expect(r.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
      expect(r.headers["content-security-policy"]).toBe(CSP_DEMONIO);
      expect(r.headers["x-content-type-options"]).toBe("nosniff");
      expect(r.headers.vary).toBeUndefined();
      expect(r.headers["referrer-policy"]).toBeUndefined();
      expect(llegadas.at(-1)?.url).toBe(`/site-assets/c-${hex}.${ext}`);
      expect(llegadas.at(-1)?.headers.authorization).toBeUndefined();
      expect(llegadas.at(-1)?.headers.cookie).toBeUndefined();
    }
    expect(llegadas).toHaveLength(2);
  });
  it("un recurso de un componente, solo con GET: HEAD no llega al demonio", async () => {
    const r = await pedir("/site-assets/c-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.css", "HEAD");
    expect(r.estado).toBe(405);
    expect(llegadas).toEqual([]);
  });
  it("la página de un componente (MAE #1013): como una página, con el token y sus cabeceras, solo HTML", async () => {
    respuestas.set("/kb/k/site/changes", pagina("<!doctype html><main>cambios</main>"));
    const r = await pedir("/kb/k/site/changes?x=1", "GET", { Cookie: "__Host-s=abc" });
    expect(r.estado).toBe(200);
    expect(r.cuerpo).toBe("<!doctype html><main>cambios</main>");
    expect(r.headers["content-type"]).toBe("text/html; charset=utf-8");
    expect(r.headers["cache-control"]).toBe("private, no-store");
    expect(r.headers["content-security-policy"]).toBe(CSP_DEMONIO);
    expect(r.headers["referrer-policy"]).toBe("no-referrer");
    expect(r.headers["x-content-type-options"]).toBe("nosniff");
    expect(r.headers.vary).toBe("Cookie");
    expect(llegadas.map((l) => l.url)).toEqual(["/kb/k/site/changes"]);
    expect(llegadas[0]?.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(llegadas[0]?.headers.cookie).toBeUndefined();
  });
  it.each([
    "/kb/k/site/..",
    "/kb/k/site/%2e%2e",
    "/kb/k/site/",
    "/kb/k/site/changes/",
    "/kb/k/site/a/b",
    "/kb/k/site/%63hanges",
    `/kb/k/site/${"a".repeat(513)}`,
    "/kb/k/site",
    "/kb/k/Site",
    "/kb/k/Site/changes",
    "/site-assets/c-0123456789abcdef.js",
    "/site-assets/c-0123456789ABCDEF0123456789abcdef.js",
    "/site-assets/c-0123456789abcdef0123456789abcdef.mjs",
  ])("%s no llega al demonio, y es la 404", async (ruta) => {
    const r = await pedir(ruta);
    expect(llegadas).toEqual([]);
    expect(r.estado).toBe(404);
    expect(r.cuerpo).toBe(NO_EXISTE);
  });
  it("lo que no es GET ni HEAD no llega", async () => {
    const r = await pedir("/kb/k/n", "POST");
    expect(r.estado).toBe(405);
    expect(llegadas).toEqual([]);
  });
});

describe("las cabeceras: las escribe el servidor", () => {
  it("las de una página, fijadas, y ninguna otra del demonio", async () => {
    respuestas.set(
      "/kb/k/n",
      pagina(undefined, {
        "Set-Cookie": "demonio=1",
        Location: "https://otro.example/",
        "Access-Control-Allow-Origin": "*",
        Link: "</x>; rel=preload",
        "X-Otra": "1",
      }),
    );
    const r = await pedir("/kb/k/n");
    expect(r.estado).toBe(200);
    expect(r.headers["content-security-policy"]).toBe(CSP_DEMONIO);
    expect(r.headers["x-content-type-options"]).toBe("nosniff");
    expect(r.headers["referrer-policy"]).toBe("no-referrer");
    expect(r.headers["cache-control"]).toBe("private, no-store");
    expect(r.headers.vary).toBe("Cookie");
    expect(r.headers["content-type"]).toBe("text/html; charset=utf-8");
    for (const h of ["set-cookie", "location", "access-control-allow-origin", "link", "x-otra"])
      expect(r.headers[h], h).toBeUndefined();
  });
  it.each(Object.keys(DE_PAGINA))("sin %s del demonio, 502", async (k) => {
    const c: Record<string, string> = Object.fromEntries(
      Object.entries({ ...DE_PAGINA, "Content-Type": "text/html" }).filter(([n]) => n !== k),
    );
    respuestas.set("/kb/k/n", { estado: 200, cabeceras: c, cuerpo: "secreto" });
    const r = await pedir("/kb/k/n");
    expect(r.estado).toBe(502);
    expect(r.cuerpo).not.toContain("secreto");
  });
  it("una CSP más floja, o repetida, es un 502", async () => {
    respuestas.set(
      "/kb/k/n",
      pagina(undefined, {
        "Content-Security-Policy": `${CSP_DEMONIO}; script-src 'unsafe-inline'`,
      }),
    );
    expect((await pedir("/kb/k/n")).estado).toBe(502);
    respuestas.set("/kb/k/m", {
      estado: 200,
      cabeceras: { ...DE_PAGINA },
      cuerpo: "x",
    });
    // Dos Content-Security-Policy: fetch las junta, y ya no es el valor fijado.
    demonioConCabeceraRepetida = true;
    expect((await pedir("/kb/k/m")).estado).toBe(502);
    demonioConCabeceraRepetida = false;
  });
  it("un guion del sitio (MAE #1002), como guion: el tipo, el de su extensión, si el demonio dice lo mismo", async () => {
    respuestas.set("/site-assets/router-0123456789abcdef.js", {
      estado: 200,
      cabeceras: { ...DE_HOJA, "Content-Type": "text/javascript; charset=utf-8" },
      cuerpo: "export {};",
    });
    sesion = null;
    const r = await pedir("/site-assets/router-0123456789abcdef.js");
    expect(r.estado).toBe(200);
    expect(r.headers["content-type"]).toBe("text/javascript; charset=utf-8");
    expect(r.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
    expect(r.cuerpo).toBe("export {};");
  });
  it.each([
    ["/site-assets/prepaint-6666666666666666.js", "text/html; charset=utf-8"],
    ["/site-assets/prepaint-7777777777777777.js", "text/css; charset=utf-8"],
    ["/site-assets/prepaint-8888888888888888.js", ""],
    ["/site-assets/palette-9999999999999999.css", "text/javascript; charset=utf-8"],
  ])(
    "%s con Content-Type «%s» del demonio: no se sirve con el tipo del nombre, 502",
    async (ruta, tipo) => {
      const cabeceras: Record<string, string> = { ...DE_HOJA };
      if (tipo !== "") cabeceras["Content-Type"] = tipo;
      respuestas.set(ruta, { estado: 200, cabeceras, cuerpo: "alert(1)" });
      sesion = null;
      expect((await pedir(ruta)).estado).toBe(502);
    },
  );
  it.each([
    ["/site-assets/c-11111111111111111111111111111111.js", "text/css; charset=utf-8"],
    ["/site-assets/c-22222222222222222222222222222222.js", "text/html; charset=utf-8"],
    ["/site-assets/c-33333333333333333333333333333333.js", ""],
    ["/site-assets/c-44444444444444444444444444444444.css", "text/javascript; charset=utf-8"],
  ])(
    "el recurso de un componente %s con Content-Type «%s» del demonio: 502",
    async (ruta, tipo) => {
      const cabeceras: Record<string, string> = { ...DE_HOJA };
      if (tipo !== "") cabeceras["Content-Type"] = tipo;
      respuestas.set(ruta, { estado: 200, cabeceras, cuerpo: "alert(1)" });
      sesion = null;
      const r = await pedir(ruta);
      expect(r.estado).toBe(502);
      expect(r.cuerpo).not.toContain("alert");
    },
  );
  it("el recurso de un componente sin las cabeceras de un recurso: 502", async () => {
    for (const [i, k] of Object.keys(DE_HOJA).entries()) {
      const c: Record<string, string> = Object.fromEntries(
        Object.entries({ ...DE_HOJA, "Content-Type": "text/css; charset=utf-8" }).filter(
          ([n]) => n !== k,
        ),
      );
      const ruta = `/site-assets/c-${String(i).repeat(32)}.css`;
      respuestas.set(ruta, { estado: 200, cabeceras: c, cuerpo: ".x{}" });
      expect((await pedir(ruta)).estado, k).toBe(502);
    }
  });
  it("la página de un componente que no es HTML, o sin las cabeceras de una página: 502, sin nada de ella", async () => {
    const casos: [string, Record<string, string>][] = [
      ["JSON", { ...DE_PAGINA, "Content-Type": "application/json; charset=utf-8" }],
      ["guion", { ...DE_PAGINA, "Content-Type": "text/javascript; charset=utf-8" }],
      ["sin tipo", { ...DE_PAGINA }],
      ["las de un recurso", { ...DE_HOJA, "Content-Type": "text/html; charset=utf-8" }],
    ];
    for (const [que, cabeceras] of casos) {
      respuestas.set("/kb/k/site/changes", { estado: 200, cabeceras, cuerpo: '{"secreto":1}' });
      const r = await pedir("/kb/k/site/changes");
      expect(r.estado, que).toBe(502);
      expect(r.cuerpo).not.toContain("secreto");
    }
  });
  it("las de la hoja: sin una de ellas, 502", async () => {
    const c: Record<string, string> = { ...DE_HOJA };
    delete c["cache-control"];
    respuestas.set("/site-assets/palette-1111111111111111.css", {
      estado: 200,
      cabeceras: c,
      cuerpo: "x",
    });
    expect((await pedir("/site-assets/palette-1111111111111111.css")).estado).toBe(502);
  });
  it("un 3xx del demonio no se sigue: 502", async () => {
    respuestas.set("/kb/k/n", {
      estado: 302,
      cabeceras: { ...DE_PAGINA, Location: "/kb/k/otra" },
      cuerpo: "",
    });
    const r = await pedir("/kb/k/n");
    expect(r.estado).toBe(502);
    expect(llegadas.map((l) => l.url)).toEqual(["/kb/k/n"]);
  });
  it("un 5xx del demonio: 502, sin nada de su respuesta", async () => {
    respuestas.set("/kb/k/n", {
      estado: 500,
      cabeceras: { ...DE_PAGINA },
      cuerpo: "traza secreta",
    });
    const r = await pedir("/kb/k/n");
    expect(r.estado).toBe(502);
    expect(r.cuerpo).not.toContain("traza");
  });
});

describe("las negativas no dicen si una página existe", () => {
  it("la 404 del demonio, la de una ruta que no cabe y la de una hoja que no es: iguales", async () => {
    const delDemonio = huella(await pedir("/kb/k/no-existe"));
    expect(llegadas).toHaveLength(1);
    const noCabe = huella(await pedir("/kb/k/a/b"));
    const hojaMala = huella(await pedir("/site-assets/otra.css"));
    expect(delDemonio.estado).toBe(404);
    expect(delDemonio.cuerpo).toBe(NO_EXISTE);
    expect(delDemonio.cuerpo).not.toContain("daemon");
    expect(noCabe).toEqual(delDemonio);
    expect(hojaMala).toEqual(delDemonio);
    expect(delDemonio.h.vary).toBe("Cookie");
    expect(delDemonio.h["cache-control"]).toBe("private, no-store");
    expect(delDemonio.h["set-cookie"]).toBeUndefined();
  });
  it("la página de un componente: la 404 del demonio (otro nombre, o una KB sin componentes) es la fijada", async () => {
    const referencia = huella(await pedir("/kb/k/no-existe"));
    expect(huella(await pedir("/kb/k/site/no-existe"))).toEqual(referencia);
    expect(llegadas.at(-1)?.url).toBe("/kb/k/site/no-existe");
    expect(llegadas.at(-1)?.headers.authorization).toBe(`Bearer ${TOKEN}`);
    // Y la de un nombre que no cabe, sin preguntar.
    const antes = llegadas.length;
    expect(huella(await pedir("/kb/k/site/%2e%2e"))).toEqual(referencia);
    expect(llegadas).toHaveLength(antes);
    // Y la de un recurso de componente que el demonio no tiene.
    sesion = null;
    expect(huella(await pedir("/site-assets/c-55555555555555555555555555555555.js"))).toEqual(
      referencia,
    );
  });
  it("sin sesión, la página de un componente es la misma redirección, sin preguntar", async () => {
    respuestas.set("/kb/k/site/changes", pagina());
    sesion = null;
    const a = huella(await pedir("/kb/k/site/changes"));
    expect(a.estado).toBe(302);
    expect(a.h.location).toBe(`${ENTRAR}?a=${encodeURIComponent("/kb/k/site/changes")}`);
    expect(sinVuelta(a)).toEqual(sinVuelta(huella(await pedir("/kb/k/n"))));
    expect(llegadas).toEqual([]);
  });
  it("sin sesión: a entrar y de vuelta a la página pedida, la exista o no, sin preguntar al demonio", async () => {
    respuestas.set("/kb/k/existe", pagina());
    sesion = null;
    const a = huella(await pedir("/kb/k/existe"));
    const b = huella(await pedir("/kb/k/no-existe"));
    expect(llegadas).toEqual([]);
    expect(a.estado).toBe(302);
    // La vuelta es la ruta que se pidió, en su forma canónica: nada de lo que hay en el demonio.
    expect(a.h.location).toBe(`${ENTRAR}?a=${encodeURIComponent("/kb/k/existe")}`);
    expect(b.h.location).toBe(`${ENTRAR}?a=${encodeURIComponent("/kb/k/no-existe")}`);
    expect(sinVuelta(a)).toEqual(sinVuelta(b));
    expect(a.h.vary).toBe("Cookie");
    expect(a.h["cache-control"]).toBe("private, no-store");
  });
  it("sin sesión: la vuelta, en la forma canónica del lector; sin ella si la ruta no es una página", async () => {
    sesion = null;
    const loc = async (ruta: string) => (await pedir(ruta)).headers.location;
    // Lo codificado de más, en su forma canónica; la consulta no vuelve.
    expect(await loc("/kb/k/%6E?x=1")).toBe(`${ENTRAR}?a=${encodeURIComponent("/kb/k/n")}`);
    expect(await loc("/kb/k/")).toBe(`${ENTRAR}?a=${encodeURIComponent("/kb/k/")}`);
    expect(await loc("/kb/k/tags/t")).toBe(`${ENTRAR}?a=${encodeURIComponent("/kb/k/tags/t")}`);
    // Ninguna página del lector (el JSON del explorador, una KB que no es un kb-id, un tramo de más):
    // a entrar sin vuelta, igual que siempre.
    for (const r of ["/kb/k/explorer.json", "/kb/K/n", "/kb/k/a/b/c", "/kb/k/%2e%2e"])
      expect(await loc(r), r).toBe(ENTRAR);
    expect(llegadas).toEqual([]);
  });
  it("un token que no se renueva es como no tener sesión", async () => {
    sesion = { token: () => Promise.resolve(null) };
    const r = huella(await pedir("/kb/k/n"));
    expect(llegadas).toEqual([]);
    sesion = null;
    expect(r).toEqual(huella(await pedir("/kb/k/n")));
  });
  it("un 403 del demonio (la puerta de grupo, antes de la ruta y sin las cabeceras del sitio): la misma 404", async () => {
    const referencia = huella(await pedir("/kb/k/no-existe"));
    respuestas.set("/kb/k/n", {
      estado: 403,
      cabeceras: { "content-type": "application/json" },
      // Lo que manda el demonio (MAE 0.14.182, oauth.rs: group_refusal y kinded_response).
      cuerpo: JSON.stringify({
        error: "insufficient_scope",
        error_description: "this token carries none of the groups oauth.allowed_groups names",
        kind: "group_required",
      }),
    });
    const r = huella(await pedir("/kb/k/n"));
    expect(r).toEqual(referencia);
    expect(r.cuerpo).not.toContain("group");
  });
  it("otro 403 (no el de la puerta de grupo) es un fallo: 502, sin su cuerpo", async () => {
    for (const [cabeceras, cuerpo] of [
      [{ "content-type": "text/html" }, "<h1>403 Forbidden</h1>"],
      [{ "content-type": "application/json" }, '{"error":"insufficient_scope"}'],
      [{ "content-type": "application/json" }, '{"error":"group_required"}'],
      [
        { "content-type": "application/json" },
        '{"error":"insufficient_scope","kind":"identity_not_bound"}',
      ],
      [{ "content-type": "application/json" }, '{"error":"invalid_token","kind":"group_required"}'],
      [{ "content-type": "application/json" }, "no es json"],
      [{ "content-type": "text/plain" }, '{"error":"insufficient_scope","kind":"group_required"}'],
    ] as const) {
      respuestas.set("/kb/k/n", { estado: 403, cabeceras: { ...cabeceras }, cuerpo });
      const r = await pedir("/kb/k/n");
      expect(r.estado).toBe(502);
      expect(r.cuerpo).not.toContain("403");
    }
  });
  it("la portada contra un demonio de antes de #988 (su sonda del portador: 200 en JSON, con el principal): 502, sin nada de ella", async () => {
    respuestas.set("/kb/k/", {
      estado: 200,
      cabeceras: { "content-type": "application/json" },
      cuerpo: '{"principal":"SHA256:secreto","kind":"idp"}',
    });
    const r = await pedir("/kb/k/");
    expect(llegadas.map((l) => l.url)).toEqual(["/kb/k/"]);
    expect(r.estado).toBe(502);
    expect(r.cuerpo).not.toContain("SHA256");
    // Y aunque llevara todas las cabeceras de una página: no es HTML, no pasa.
    respuestas.set("/kb/k/", {
      estado: 200,
      cabeceras: { ...DE_PAGINA, "content-type": "application/json" },
      cuerpo: '{"principal":"SHA256:secreto","kind":"idp"}',
    });
    const r2 = await pedir("/kb/k/");
    expect(r2.estado).toBe(502);
    expect(r2.cuerpo).not.toContain("SHA256");
  });
  it("la portada y el índice de etiquetas, como una página: con el token, y su 404 es la fijada", async () => {
    respuestas.set("/kb/k/", pagina());
    const p = await pedir("/kb/k/");
    expect(p.estado).toBe(200);
    expect(llegadas.at(-1)?.headers.authorization).toBe(`Bearer ${TOKEN}`);
    const referencia = huella(await pedir("/kb/k/no-existe"));
    expect(huella(await pedir("/kb/k/tags"))).toEqual(referencia);
  });
  it("el explorador (MAE #1007): JSON con las cabeceras de una página, con el token; como JSON, y su 404 es la fijada", async () => {
    const lista = '{"groups":[{"pages":[{"href":"/kb/k/n","title":"N"}],"tag":"t"}],"untagged":[]}';
    respuestas.set("/kb/k/explorer.json", {
      estado: 200,
      cabeceras: { ...DE_PAGINA, "Content-Type": "application/json; charset=utf-8" },
      cuerpo: lista,
    });
    const r = await pedir("/kb/k/explorer.json");
    expect(r.estado).toBe(200);
    expect(r.cuerpo).toBe(lista);
    expect(r.headers["content-type"]).toBe("application/json; charset=utf-8");
    expect(r.headers["cache-control"]).toBe("private, no-store");
    expect(r.headers["content-security-policy"]).toBe(DE_PAGINA["content-security-policy"]);
    expect(llegadas.at(-1)?.url).toBe("/kb/k/explorer.json");
    expect(llegadas.at(-1)?.headers.authorization).toBe(`Bearer ${TOKEN}`);
    const referencia = huella(await pedir("/kb/k/no-existe"));
    respuestas.delete("/kb/k/explorer.json");
    expect(huella(await pedir("/kb/k/explorer.json"))).toEqual(referencia);
  });
  it("el explorador que no es un objeto JSON en UTF-8 con las cabeceras de una página: 502, sin nada de él; y una página en JSON, igual", async () => {
    const json = "application/json; charset=utf-8";
    const casos: [string, Record<string, string>, string | Buffer][] = [
      ["HTML", { ...DE_PAGINA, "Content-Type": "text/html; charset=utf-8" }, "<main>no</main>"],
      ["JSON que no se lee", { ...DE_PAGINA, "Content-Type": json }, "{no es json"],
      ["vacío", { ...DE_PAGINA, "Content-Type": json }, ""],
      // Un byte que no es UTF-8 dentro de una cadena: con un descodificador que no fuera estricto,
      // pasaría como U+FFFD.
      [
        "UTF-8 roto",
        { ...DE_PAGINA, "Content-Type": json },
        Buffer.from([0x7b, 0x22, 0xff, 0x22, 0x3a, 0x31, 0x7d]),
      ],
      ["una lista, no un objeto", { ...DE_PAGINA, "Content-Type": json }, "[]"],
      ["null", { ...DE_PAGINA, "Content-Type": json }, "null"],
      [
        "sin la CSP de una página",
        { ...DE_PAGINA, "Content-Security-Policy": "default-src *", "Content-Type": json },
        "{}",
      ],
    ];
    for (const [que, cabeceras, cuerpo] of casos) {
      respuestas.set("/kb/k/explorer.json", { estado: 200, cabeceras, cuerpo });
      const r = await pedir("/kb/k/explorer.json");
      expect(r.estado, que).toBe(502);
      if (typeof cuerpo === "string" && cuerpo !== "") expect(r.cuerpo).not.toContain(cuerpo);
    }
    respuestas.set("/kb/k/n", {
      estado: 200,
      cabeceras: { ...DE_PAGINA, "Content-Type": "application/json; charset=utf-8" },
      cuerpo: "{}",
    });
    expect((await pedir("/kb/k/n")).estado).toBe(502);
  });
  it("un 401 del demonio con sesión: a la página de la sesión, no a entrar (sería un bucle)", async () => {
    respuestas.set("/kb/k/n", { estado: 401, cabeceras: { ...DE_PAGINA }, cuerpo: "" });
    const r = await pedir("/kb/k/n");
    expect(r.estado).toBe(302);
    expect(r.headers.location).toBe(SESION);
  });
});

describe("lo que cuida el servidor", () => {
  const hojaBuena = (nombre: string) => {
    respuestas.set(`/site-assets/${nombre}`, {
      estado: 200,
      cabeceras: { ...DE_HOJA, "Content-Type": "text/css" },
      cuerpo: ":root{}",
    });
  };
  it("la hoja se pide al demonio una vez: después, y a la vez, sale de lo guardado", async () => {
    hojaBuena("palette-2222222222222222.css");
    await pedir("/site-assets/palette-2222222222222222.css");
    await pedir("/site-assets/palette-2222222222222222.css");
    hojaBuena("palette-3333333333333333.css");
    await Promise.all([
      pedir("/site-assets/palette-3333333333333333.css"),
      pedir("/site-assets/palette-3333333333333333.css"),
      pedir("/site-assets/palette-3333333333333333.css"),
    ]);
    expect(llegadas.map((l) => l.url)).toEqual([
      "/site-assets/palette-2222222222222222.css",
      "/site-assets/palette-3333333333333333.css",
    ]);
  });
  it("una hoja que falló no se guarda: la siguiente vez se vuelve a pedir", async () => {
    const r1 = await pedir("/site-assets/palette-4444444444444444.css");
    expect(r1.estado).toBe(404);
    hojaBuena("palette-4444444444444444.css");
    expect((await pedir("/site-assets/palette-4444444444444444.css")).estado).toBe(200);
    expect(llegadas).toHaveLength(2);
  });
  it("la hoja, solo con GET: HEAD no llega al demonio", async () => {
    hojaBuena("palette-5555555555555555.css");
    const r = await pedir("/site-assets/palette-5555555555555555.css", "HEAD");
    expect(r.estado).toBe(405);
    expect(llegadas).toEqual([]);
  });
  it("sin sesión, toda ruta /kb/…, bien formada o no, es la misma redirección (salvo su vuelta)", async () => {
    sesion = null;
    const bien = huella(await pedir("/kb/k/n"));
    for (const ruta of ["/kb/k/a/b", "/kb/K/n", "/kb/k/..", "/kb/"]) {
      const mal = huella(await pedir(ruta));
      expect(sinVuelta(mal), ruta).toEqual(sinVuelta(bien));
      // Una ruta que no es una página no vuelve: a entrar sin más.
      expect(mal.h.location, ruta).toBe(ENTRAR);
    }
    expect(bien.estado).toBe(302);
    expect(llegadas).toEqual([]);
  });
  it("el demonio es un origen: con ruta, consulta o ancla no arranca", () => {
    for (const d of [
      "http://127.0.0.1:1/prefijo",
      "http://127.0.0.1:1/?x=1",
      "http://127.0.0.1:1/#a",
    ])
      expect(
        () =>
          crearLector({
            demonio: new URL(d),
            sesionDe: () => null,
            entrar: ENTRAR,
            sesion: SESION,
          }),
        d,
      ).toThrow();
  });
});

describe("la 404 de una persona sin ninguna KB: dónde vincular su clave", () => {
  const CLAVE = paginaClaveDe;
  let conPista: Server;
  let puertoPista = 0;
  beforeAll(async () => {
    const pd = (demonio.address() as AddressInfo).port;
    conPista = crearLector({
      demonio: new URL(`http://127.0.0.1:${String(pd)}`),
      sesionDe: () => sesion,
      entrar: ENTRAR,
      sesion: SESION,
      plazoMs: 2000,
      paginaClave: CLAVE,
      origen: "https://servidor.example",
    });
    await new Promise<void>((ok) => conPista.listen(0, "127.0.0.1", ok));
    puertoPista = (conPista.address() as AddressInfo).port;
  });
  afterAll(async () => {
    await new Promise((ok) => conPista.close(ok));
  });
  const pedirPista = (ruta: string) =>
    new Promise<{ estado: number; cuerpo: string }>((ok, mal) => {
      const q = request({ host: "127.0.0.1", port: puertoPista, path: ruta }, (r) => {
        const t: Buffer[] = [];
        r.on("data", (b: Buffer) => t.push(b));
        r.on("end", () => {
          ok({ estado: r.statusCode ?? 0, cuerpo: Buffer.concat(t).toString("utf8") });
        });
      });
      q.on("error", mal);
      q.end();
    });
  const misKbs = (kbs: unknown[]) => {
    respuestas.set("/", {
      estado: 200,
      cabeceras: { "content-type": "application/json" },
      cuerpo: JSON.stringify({ jsonrpc: "2.0", id: 1, result: { kbs } }),
    });
  };

  it("la página de la clave es la ruta de la clave del editor (src/editor/rutas.ts)", () => {
    for (const kb of ["k", "kb-1", "0eecc885-b0f2-49e0-982d-e3918374cded", "a".repeat(63)])
      expect(paginaClaveDe(kb), kb).toBe(rutaDe({ vista: "clave", kb }));
  });

  it("sin ninguna KB (kb/query.my_kbs vacía): la 404 con el enlace a la clave de esa KB", async () => {
    misKbs([]);
    const r = await pedirPista("/kb/0eecc885-b0f2-49e0-982d-e3918374cded/n1");
    expect(r.estado).toBe(404);
    expect(r.cuerpo).toBe(noExisteConPista(CLAVE, "0eecc885-b0f2-49e0-982d-e3918374cded"));
    expect(r.cuerpo).toContain('href="/_/editor/0eecc885-b0f2-49e0-982d-e3918374cded/clave"');
    const mis = llegadas.find((l) => l.url === "/");
    expect(mis?.headers["authorization"]).toBe(`Bearer ${TOKEN}`);
    expect(mis?.headers["origin"]).toBe("https://servidor.example");
  });

  it("con alguna KB, o si my_kbs falla o no tiene su forma: la 404 de siempre", async () => {
    for (const poner of [
      () => {
        misKbs([{ kb_id: "otra", role: "editor" }]);
      },
      () => {
        respuestas.set("/", { estado: 403, cabeceras: {}, cuerpo: "{}" });
      },
      () => {
        respuestas.set("/", {
          estado: 200,
          cabeceras: { "content-type": "application/json" },
          cuerpo: '{"result":{}}',
        });
      },
      () => {
        respuestas.set("/", { estado: 200, cabeceras: {}, cuerpo: "no es JSON" });
      },
    ]) {
      respuestas = new Map();
      poner();
      const r = await pedirPista("/kb/k/n1");
      expect(r.estado).toBe(404);
      expect(r.cuerpo).toBe(NO_EXISTE);
    }
  });

  it("la puerta de grupo, también: con la pista solo si no tiene ninguna KB", async () => {
    respuestas.set("/kb/k/n", {
      estado: 403,
      cabeceras: { "content-type": "application/json" },
      cuerpo: JSON.stringify({ error: "insufficient_scope", kind: "group_required" }),
    });
    misKbs([]);
    expect((await pedirPista("/kb/k/n")).cuerpo).toBe(noExisteConPista(CLAVE, "k"));
  });

  it("sin la página de la clave (sin editor): la 404 de siempre, y my_kbs no se pide", async () => {
    misKbs([]);
    const r = await pedir("/kb/k/n1");
    expect(r.cuerpo).toBe(NO_EXISTE);
    expect(llegadas.some((l) => l.url === "/")).toBe(false);
  });
});
