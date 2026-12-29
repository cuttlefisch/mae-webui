// SPDX-License-Identifier: GPL-3.0-or-later
// Las cabeceras de seguridad en TODAS las respuestas del servidor: se recorre una lista de peticiones,
// una por clase de ruta y por caso (con y sin sesión, con éxito, redirección, negativa y error), y cada
// respuesta tiene que cumplir las mismas reglas:
// - todas: X-Content-Type-Options: nosniff y un Cache-Control;
// - las de HTML: una CSP con frame-ancestors 'none' (ningún otro sitio la enmarca) y Referrer-Policy;
// - cada cookie: __Host-, Secure, HttpOnly y SameSite.
// Una ruta nueva entra en la lista; una respuesta que se salte una regla la hace caer.
import { createServer, request, type IncomingHttpHeaders, type Server } from "node:http";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DE_HOJA, DE_PAGINA } from "../../src/servicio/bff/cabeceras.ts";
import { crearServidor } from "../../src/servicio/bff/servidor.ts";
import { COOKIE_ENTRADA, COOKIE_SESION } from "../../src/servicio/sesion/rutas.ts";
import { CONFIG, Proveedor } from "../comun/proveedor-oidc.ts";

const SECRETO = "un-secreto-de-prueba-bastante-largo";
const ORIGEN = "https://servidor.example";

interface Respuesta {
  estado: number;
  headers: IncomingHttpHeaders;
  cuerpo: string;
}

let demonio: Server;
let servidor: Server;
let p: Proveedor;
let puerto = 0;
let construccion = "";
let sesion = "";
/** La vuelta con éxito (la que pone la cookie de sesión): un caso más. */
let vuelta: Respuesta | null = null;

function pedir(
  ruta: string,
  o: { metodo?: string; headers?: Record<string, string>; cuerpo?: string } = {},
): Promise<Respuesta> {
  return new Promise((ok, mal) => {
    const q = request(
      {
        host: "127.0.0.1",
        port: puerto,
        path: ruta,
        method: o.metodo ?? "GET",
        headers: o.headers,
        agent: false,
      },
      (res) => {
        const partes: Buffer[] = [];
        res.on("data", (b: Buffer) => partes.push(b));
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
    q.end(o.cuerpo);
  });
}

const valor = (r: Respuesta, nombre: string) =>
  (r.headers["set-cookie"] ?? [])
    .find((l) => l.startsWith(`${nombre}=`))
    ?.split(";")[0]
    ?.split("=")[1] ?? "";

beforeAll(async () => {
  p = new Proveedor();
  p.secreto = SECRETO;
  p.vuelta = `${ORIGEN}/_/vuelta`;
  // El demonio contesta como el de verdad: una página con sus cabeceras, la hoja con las suyas, y
  // JSON-RPC con un error de método (el contenido no importa aquí, solo lo que el servidor añade).
  demonio = createServer((req, res) => {
    const url = req.url ?? "";
    if (url.startsWith("/site-assets/")) {
      res.writeHead(200, { ...DE_HOJA, "Content-Type": "text/css" });
      res.end("main{}");
      return;
    }
    if (req.method === "POST") {
      req.resume();
      req.on("end", () => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end('{"jsonrpc":"2.0","id":1,"error":{"code":-32601,"message":"no"}}');
      });
      return;
    }
    res.writeHead(200, { ...DE_PAGINA, "Content-Type": "text/html; charset=utf-8" });
    res.end("<main>página</main>");
  });
  await new Promise<void>((ok) => demonio.listen(0, "127.0.0.1", ok));
  const pd = (demonio.address() as AddressInfo).port;
  construccion = mkdtempSync(join(tmpdir(), "mae-web-construccion-"));
  mkdirSync(join(construccion, "src", "editor"), { recursive: true });
  mkdirSync(join(construccion, "assets"));
  writeFileSync(join(construccion, "src", "editor", "app.html"), "<!doctype html><p>editor</p>");
  writeFileSync(join(construccion, "src", "editor", "clave.html"), "<!doctype html><p>clave</p>");
  writeFileSync(join(construccion, "assets", "app-0a1b2c3d.js"), "export{}");
  const s = crearServidor({
    demonio: new URL(`http://127.0.0.1:${String(pd)}`),
    origen: ORIGEN,
    sesiones: {
      oidc: { ...CONFIG, vuelta: `${ORIGEN}/_/vuelta`, secreto: SECRETO },
      dependencias: { pedir: p.pedir, ahora: () => p.ahora },
    },
    editor: { origenes: [ORIGEN], construccion },
  });
  servidor = s.servidor;
  await new Promise<void>((ok) => servidor.listen(0, "127.0.0.1", ok));
  puerto = (servidor.address() as AddressInfo).port;
  // Una sesión, de punta a punta.
  const e = await pedir("/_/entrar");
  const { code, state } = p.autorizar(e.headers.location ?? "");
  const v = await pedir(`/_/vuelta?code=${code}&state=${state}`, {
    headers: { Cookie: `${COOKIE_ENTRADA}=${valor(e, COOKIE_ENTRADA)}` },
  });
  sesion = `${COOKIE_SESION}=${valor(v, COOKIE_SESION)}`;
  vuelta = v;
  expect(valor(v, COOKIE_SESION)).not.toBe("");
});

afterAll(async () => {
  servidor.closeAllConnections();
  await new Promise((ok) => servidor.close(ok));
  await new Promise((ok) => demonio.close(ok));
  rmSync(construccion, { recursive: true, force: true });
});

interface Caso {
  nombre: string;
  ruta: string;
  metodo?: string;
  conSesion?: boolean;
  headers?: Record<string, string>;
  cuerpo?: string;
}

/** Del editor: el mismo origen y la cabecera propia (guardas.ts). */
const DEL_EDITOR = {
  Origin: ORIGEN,
  "Sec-Fetch-Site": "same-origin",
  "X-Mae-Web": "1",
  "Content-Type": "application/json",
};

const CASOS: Caso[] = [
  // La raíz y la sesión.
  { nombre: "raíz sin sesión", ruta: "/" },
  { nombre: "raíz con sesión", ruta: "/", conSesion: true },
  { nombre: "sesión sin sesión", ruta: "/_/" },
  { nombre: "sesión con sesión", ruta: "/_/", conSesion: true },
  { nombre: "entrar", ruta: "/_/entrar" },
  { nombre: "vuelta sin cookie", ruta: "/_/vuelta?code=x&state=y" },
  { nombre: "salir sin CSRF", ruta: "/_/salir", metodo: "POST", conSesion: true },
  { nombre: "sesión, otro método", ruta: "/_/", metodo: "DELETE" },
  // El lector.
  { nombre: "lector sin sesión", ruta: "/kb/kb-a/" },
  { nombre: "lector con sesión", ruta: "/kb/kb-a/", conSesion: true },
  { nombre: "lector, página que no existe", ruta: "/no/existe", conSesion: true },
  { nombre: "lector, ruta rota", ruta: "/kb/%ZZ/", conSesion: true },
  { nombre: "hoja del sitio", ruta: "/site-assets/palette-0123456789abcdef.css", conSesion: true },
  {
    nombre: "hoja, otro método",
    ruta: "/site-assets/palette-0123456789abcdef.css",
    metodo: "POST",
  },
  // Las páginas del editor (estaticos.ts).
  { nombre: "editor sin sesión", ruta: "/_/editor/kb-a/" },
  { nombre: "editor con sesión", ruta: "/_/editor/kb-a/", conSesion: true },
  { nombre: "editor, un nodo", ruta: "/_/editor/kb-a/nodo/n%201", conSesion: true },
  { nombre: "editor, la clave", ruta: "/_/editor/kb-a/clave", conSesion: true },
  { nombre: "recurso del editor", ruta: "/assets/app-0a1b2c3d.js" },
  { nombre: "recurso que no está", ruta: "/assets/no-esta-0a1b2c3d.js" },
  { nombre: "editor, otro método", ruta: "/_/editor/kb-a/", metodo: "POST", conSesion: true },
  // La pasarela del editor y la de revisiones.
  {
    nombre: "consulta sin sesión",
    ruta: "/_/kb/query",
    metodo: "POST",
    headers: DEL_EDITOR,
    cuerpo: "{}",
  },
  {
    nombre: "consulta de otro origen",
    ruta: "/_/kb/query",
    metodo: "POST",
    conSesion: true,
    headers: { ...DEL_EDITOR, Origin: "https://otro.example" },
    cuerpo: "{}",
  },
  {
    nombre: "consulta con sesión",
    ruta: "/_/kb/query",
    metodo: "POST",
    conSesion: true,
    headers: DEL_EDITOR,
    cuerpo: '{"jsonrpc":"2.0","id":1,"method":"kb/query.my_kbs","params":{}}',
  },
  {
    nombre: "revisión sin sesión",
    ruta: "/_/kb/review",
    metodo: "POST",
    headers: DEL_EDITOR,
    cuerpo: "{}",
  },
  {
    nombre: "identidad sin sesión",
    ruta: "/_/identity/challenge",
    metodo: "POST",
    headers: DEL_EDITOR,
    cuerpo: "{}",
  },
  {
    nombre: "blob sin sesión",
    ruta: "/_/kb/kb-a/blobs/0000000000000000000000000000000000000000000000000000000000000000",
    headers: { Origin: ORIGEN, "Sec-Fetch-Site": "same-origin" },
  },
  {
    nombre: "blob con sesión (no es un PDF)",
    ruta: "/_/kb/kb-a/blobs/0000000000000000000000000000000000000000000000000000000000000000",
    conSesion: true,
    headers: { Origin: ORIGEN, "Sec-Fetch-Site": "same-origin" },
  },
  {
    nombre: "yo sin sesión",
    ruta: "/_/yo",
    headers: { Origin: ORIGEN, "Sec-Fetch-Site": "same-origin", "X-Mae-Web": "1" },
  },
  {
    nombre: "yo con sesión",
    ruta: "/_/yo",
    conSesion: true,
    headers: { Origin: ORIGEN, "Sec-Fetch-Site": "same-origin", "X-Mae-Web": "1" },
  },
  {
    nombre: "ticket sin sesión",
    ruta: "/_/ws/ticket",
    metodo: "POST",
    headers: DEL_EDITOR,
    cuerpo: "{}",
  },
  {
    nombre: "ticket con sesión, sin cabecera propia",
    ruta: "/_/ws/ticket",
    metodo: "POST",
    conSesion: true,
    headers: { Origin: ORIGEN },
  },
];

const respuestas = new Map<string, Respuesta>();

describe("las cabeceras de seguridad, en cada respuesta", () => {
  beforeAll(async () => {
    for (const c of CASOS)
      respuestas.set(
        c.nombre,
        await pedir(c.ruta, {
          metodo: c.metodo ?? "GET",
          headers: { ...(c.headers ?? {}), ...(c.conSesion === true ? { Cookie: sesion } : {}) },
          ...(c.cuerpo === undefined ? {} : { cuerpo: c.cuerpo }),
        }),
      );
    if (vuelta !== null) respuestas.set("vuelta con éxito", vuelta);
  });

  it.each([...CASOS.map((c) => c.nombre), "vuelta con éxito"])("%s", (nombre) => {
    const r = respuestas.get(nombre);
    expect(r).toBeDefined();
    if (r === undefined) return;
    const h = r.headers;
    const donde = `${nombre} (${String(r.estado)})`;
    expect(h["x-content-type-options"], donde).toBe("nosniff");
    expect(h["cache-control"], donde).toBeTruthy();
    if ((h["content-type"] ?? "").startsWith("text/html")) {
      expect(h["content-security-policy"] ?? "", donde).toMatch(
        /(^|;\s*)frame-ancestors 'none'(;|$)/,
      );
      expect(h["referrer-policy"], donde).toBeTruthy();
    }
    for (const c of h["set-cookie"] ?? []) {
      expect(c, donde).toMatch(/^__Host-/);
      expect(c, donde).toMatch(/; Secure(;|$)/);
      expect(c, donde).toMatch(/; HttpOnly(;|$)/);
      expect(c, donde).toMatch(/; SameSite=(Strict|Lax)(;|$)/);
    }
  });

  it("la lista llega a cada clase de ruta, con éxitos, redirecciones, negativas y no encontradas", () => {
    const estado = (n: string) => respuestas.get(n)?.estado;
    // Que cada caso llegue a donde dice (una ruta mal escrita sería un 404 que no prueba nada).
    expect(estado("sesión con sesión")).toBe(200);
    expect(estado("lector con sesión")).toBe(200);
    expect(estado("hoja del sitio")).toBe(200);
    expect(estado("editor con sesión")).toBe(200);
    expect(estado("editor, un nodo")).toBe(200);
    expect(estado("editor, la clave")).toBe(200);
    expect(estado("editor sin sesión")).toBe(302);
    expect(estado("recurso del editor")).toBe(200);
    expect(estado("consulta con sesión")).toBe(200);
    expect(estado("yo con sesión")).toBe(200);
    // La descarga contesta con su JSON (una ruta que no existe sería el 404 en HTML).
    for (const n of ["blob sin sesión", "blob con sesión (no es un PDF)"])
      expect(respuestas.get(n)?.headers["content-type"], n).toBe("application/json");
    expect(estado("vuelta con éxito")).toBe(200);
    expect(respuestas.get("vuelta con éxito")?.headers["set-cookie"]?.length ?? 0).toBeGreaterThan(
      0,
    );
    const estados = new Set([...respuestas.values()].map((r) => Math.floor(r.estado / 100)));
    for (const familia of [2, 3, 4]) expect(estados.has(familia), String(familia)).toBe(true);
    const html = [...respuestas.values()].filter((r) =>
      (r.headers["content-type"] ?? "").startsWith("text/html"),
    );
    expect(html.length).toBeGreaterThanOrEqual(4);
  });
});
