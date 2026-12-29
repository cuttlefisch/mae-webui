// SPDX-License-Identifier: GPL-3.0-or-later
// La sesión del servidor del lector (src/servicio/sesion/, src/servicio/bff/servidor.ts; ADR-0005,
// enmienda del 2026-11-21), contra el proveedor de mentira (como
// cliente confidencial) y un demonio de prueba que apunta lo que le llega: las cookies, la entrada,
// la fijación, los plazos, salir con su CSRF y que el token de la persona solo va al demonio.
import { createHash, randomBytes } from "node:crypto";
import { createServer, request, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DE_PAGINA } from "../../src/servicio/bff/cabeceras.ts";
import { get as httpsGet } from "node:https";
import { crearCertificadoTls } from "../../desarrollo/tls-ws.ts";
import { CSP_CARCASA } from "../../src/servicio/bff/estaticos.ts";
import { crearServidor } from "../../src/servicio/bff/servidor.ts";
import { VOLVER_MAX } from "../../src/servicio/bff/volver.ts";
import { PLAZO_CIERRE_MS } from "../../src/servicio/bff/ws.ts";
import { NO_EXISTE } from "../../src/servicio/html.ts";
import { COOKIE_ENTRADA, COOKIE_SESION } from "../../src/servicio/sesion/rutas.ts";
import {
  INACTIVA_MS,
  Lleno,
  MAX_POR_PERSONA,
  MAXIMA_MS,
  Sesiones,
} from "../../src/servicio/sesion/sesiones.ts";
import { CONFIG, Proveedor } from "../comun/proveedor-oidc.ts";
import { conexionesHasta, subidaMedioAbierta } from "../comun/subida-medio-abierta.ts";

const SECRETO = "un-secreto-de-prueba-bastante-largo";
const ORIGEN = "https://lector.example";

interface Llegada {
  url: string;
  headers: IncomingHttpHeaders;
}
let llegadas: Llegada[] = [];
let demonio: Server;
let servidor: Server;
let sesiones: Sesiones;
let p: Proveedor;
let puerto = 0;

/** Monta el demonio de prueba y el servidor (con otros topes, si se dan). */
async function montar(
  topes: { maxSesiones?: number; maxEntradas?: number } = {},
  editor?: { origenes: readonly string[]; construccion?: string },
  inicio?: string,
): Promise<void> {
  llegadas = [];
  p = new Proveedor();
  p.secreto = SECRETO;
  p.vuelta = `${ORIGEN}/_/vuelta`;
  demonio = createServer((req, res) => {
    llegadas.push({ url: req.url ?? "", headers: req.headers });
    res.writeHead(200, { ...DE_PAGINA, "Content-Type": "text/html" });
    res.end("<main>página</main>");
  });
  await new Promise<void>((ok) => demonio.listen(0, "127.0.0.1", ok));
  const pd = (demonio.address() as AddressInfo).port;
  const s = crearServidor({
    demonio: new URL(`http://127.0.0.1:${String(pd)}`),
    origen: ORIGEN,
    sesiones: {
      oidc: { ...CONFIG, vuelta: `${ORIGEN}/_/vuelta`, secreto: SECRETO },
      dependencias: { pedir: p.pedir, ahora: () => p.ahora },
      ...topes,
    },
    ...(editor === undefined ? {} : { editor }),
    ...(inicio === undefined ? {} : { inicio }),
  });
  servidor = s.servidor;
  sesiones = s.sesiones;
  await new Promise<void>((ok) => servidor.listen(0, "127.0.0.1", ok));
  puerto = (servidor.address() as AddressInfo).port;
}
async function desmontar(): Promise<void> {
  await new Promise((ok) => servidor.close(ok));
  await new Promise((ok) => demonio.close(ok));
}
beforeEach(async () => {
  await montar();
});
afterEach(async () => {
  await desmontar();
});

interface Respuesta {
  estado: number;
  headers: IncomingHttpHeaders;
  cuerpo: string;
}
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

/** Las cookies que pone una respuesta: nombre → la línea entera. */
function cookies(r: Respuesta): Map<string, string> {
  const m = new Map<string, string>();
  for (const l of r.headers["set-cookie"] ?? []) m.set(l.split("=")[0] ?? "", l);
  return m;
}
const valor = (linea: string | undefined) => (linea ?? "").split(";")[0]?.split("=")[1] ?? "";

/** Entra de punta a punta; devuelve la cookie de sesión («nombre=valor»). */
async function entrar(): Promise<string> {
  const e = await pedir("/_/entrar");
  expect(e.estado).toBe(302);
  const entrada = valor(cookies(e).get(COOKIE_ENTRADA));
  const { code, state } = p.autorizar(e.headers.location ?? "");
  const v = await pedir(`/_/vuelta?code=${code}&state=${state}`, {
    headers: { Cookie: `${COOKIE_ENTRADA}=${entrada}` },
  });
  expect(v.estado).toBe(200);
  return `${COOKIE_SESION}=${valor(cookies(v).get(COOKIE_SESION))}`;
}

/** De `inicio` (una ruta de /_/entrar) a la vuelta, con `mas` añadido a la URL de la vuelta. */
async function vueltaDe(inicio: string, mas = ""): Promise<Respuesta> {
  const e = await pedir(inicio);
  expect(e.estado).toBe(302);
  const { code, state } = p.autorizar(e.headers.location ?? "");
  return pedir(`/_/vuelta?code=${code}&state=${state}${mas}`, {
    headers: { Cookie: `${COOKIE_ENTRADA}=${valor(cookies(e).get(COOKIE_ENTRADA))}` },
  });
}

/** Adónde lleva el refresco de la página de la vuelta, descodificado de su HTML (y su enlace, igual). */
function refresco(v: Respuesta): string {
  const des = (t: string) =>
    t
      .replace(/&#39;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&amp;/g, "&");
  const meta = /<meta http-equiv="refresh" content="0;url=([^"]*)">/.exec(v.cuerpo)?.[1];
  const enlace = /<a href="([^"]*)">Seguir<\/a>/.exec(v.cuerpo)?.[1];
  expect(enlace).toBe(meta);
  return des(meta ?? "");
}

/** Una construcción del editor de prueba (una sola página); se borra al acabar. */
function construccionDePrueba(): string {
  const dir = mkdtempSync(join(tmpdir(), "mae-web-construccion-"));
  mkdirSync(join(dir, "src", "editor"), { recursive: true });
  writeFileSync(join(dir, "src", "editor", "app.html"), "<!doctype html><p>editor</p>");
  return dir;
}

describe("entrar", () => {
  it("la cookie de entrada (Lax, corta) y al proveedor; la vuelta da la de sesión (Strict) y un refresco", async () => {
    const e = await pedir("/_/entrar");
    const ce = cookies(e).get(COOKIE_ENTRADA) ?? "";
    expect(ce).toMatch(
      /^__Host-mw-entrada=[A-Za-z0-9_-]{43}; Path=\/; Secure; HttpOnly; SameSite=Lax; Max-Age=600$/,
    );
    expect(new URL(e.headers.location ?? "").origin).toBe("https://idp.example");
    const { code, state } = p.autorizar(e.headers.location ?? "");
    const v = await pedir(`/_/vuelta?code=${code}&state=${state}`, {
      headers: { Cookie: `${COOKIE_ENTRADA}=${valor(ce)}` },
    });
    const cs = cookies(v).get(COOKIE_SESION) ?? "";
    expect(cs).toMatch(
      /^__Host-mw-sesion=[A-Za-z0-9_-]{43}; Path=\/; Secure; HttpOnly; SameSite=Strict$/,
    );
    expect(cookies(v).get(COOKIE_ENTRADA)).toMatch(/Max-Age=0$/);
    // Una sesión nueva: nunca el identificador de la entrada (fijación).
    expect(valor(cs)).not.toBe(valor(ce));
    expect(v.cuerpo).toContain('<meta http-equiv="refresh" content="0;url=/_/">');
    expect(v.headers.location).toBeUndefined();
    // Ningún token en lo que ve el navegador.
    for (const t of p.dados) expect(JSON.stringify(v)).not.toContain(t);
  });
  it("una vuelta sin la cookie de entrada, o con otro state, no da sesión", async () => {
    const e = await pedir("/_/entrar");
    const { code, state } = p.autorizar(e.headers.location ?? "");
    const sin = await pedir(`/_/vuelta?code=${code}&state=${state}`);
    expect(sin.estado).toBe(400);
    expect(cookies(sin).get(COOKIE_SESION)).toBeUndefined();
    const otra = await pedir("/_/entrar");
    const mala = await pedir(`/_/vuelta?code=${code}&state=otro`, {
      headers: { Cookie: `${COOKIE_ENTRADA}=${valor(cookies(otra).get(COOKIE_ENTRADA))}` },
    });
    expect(mala.estado).toBe(400);
    expect(sesiones.cuantas).toBe(0);
  });
  it("la entrada se gasta: la misma vuelta dos veces, una sesión", async () => {
    const e = await pedir("/_/entrar");
    const ce = `${COOKIE_ENTRADA}=${valor(cookies(e).get(COOKIE_ENTRADA))}`;
    const { code, state } = p.autorizar(e.headers.location ?? "");
    await pedir(`/_/vuelta?code=${code}&state=${state}`, { headers: { Cookie: ce } });
    const otra = await pedir(`/_/vuelta?code=${code}&state=${state}`, { headers: { Cookie: ce } });
    expect(otra.estado).toBe(400);
    expect(sesiones.cuantas).toBe(1);
  });
  it("/_/entrar?a=<una página del lector>: la vuelta lleva a ella, en su forma canónica y escapada", async () => {
    for (const [a, destino] of [
      ["/kb/k/n", "/kb/k/n"],
      ["/kb/k/%6E", "/kb/k/n"],
      ["/kb/k/", "/kb/k/"],
      ["/kb/k/a'b", "/kb/k/a'b"],
    ] as const) {
      const v = await vueltaDe(`/_/entrar?a=${encodeURIComponent(a)}`);
      expect(v.estado, a).toBe(200);
      expect(refresco(v), a).toBe(destino);
      expect(v.cuerpo, a).not.toContain("a'b");
    }
  });
  it("una vuelta que no es nuestra no se toma: a la de inicio", async () => {
    for (const a of [
      "//otro.example/x",
      "https://otro.example/",
      "/\\otro.example",
      "javascript:alert(1)",
      "/_/salir",
      "/_/vuelta",
      "/_/entrar",
      "/kb/k/n?x=1",
      "/kb/k/n#x",
      "/kb/k/%2e%2e",
      "/kb/k/n\n",
      "/kb/k/ n",
      "/kb/k/explorer.json",
      "/site-assets/palette-0000000000000000.css",
      `/kb/k/${"n".repeat(VOLVER_MAX)}`,
      "",
    ]) {
      const v = await vueltaDe(`/_/entrar?a=${encodeURIComponent(a)}`);
      expect(v.estado, a).toBe(200);
      expect(refresco(v), a).toBe("/_/");
    }
  });
  it("adónde se vuelve sale solo de /_/entrar, guardado con la entrada: el ?a= de la vuelta no cuenta", async () => {
    const v = await vueltaDe("/_/entrar", `&a=${encodeURIComponent("/kb/k/n")}`);
    expect(refresco(v)).toBe("/_/");
  });
  it("una ruta del editor como vuelta, solo si este servidor sirve sus páginas", async () => {
    const ruta = `/_/editor/demo/nodo/${encodeURIComponent("a/b")}`;
    expect(refresco(await vueltaDe(`/_/entrar?a=${encodeURIComponent(ruta)}`))).toBe("/_/");
    const dir = construccionDePrueba();
    try {
      await desmontar();
      await montar({}, { origenes: [ORIGEN], construccion: dir });
      expect(refresco(await vueltaDe(`/_/entrar?a=${encodeURIComponent(ruta)}`))).toBe(ruta);
      // Lo codificado de más, en la forma de rutaDe (src/editor/rutas.ts).
      const larga = "/_/editor/demo/nodo/%61%2Fb";
      expect(refresco(await vueltaDe(`/_/entrar?a=${encodeURIComponent(larga)}`))).toBe(ruta);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("sin segundo factor no hay sesión", async () => {
    p.amr = ["pwd"];
    const e = await pedir("/_/entrar");
    const { code, state } = p.autorizar(e.headers.location ?? "");
    const v = await pedir(`/_/vuelta?code=${code}&state=${state}`, {
      headers: { Cookie: `${COOKIE_ENTRADA}=${valor(cookies(e).get(COOKIE_ENTRADA))}` },
    });
    expect(v.estado).toBe(400);
    expect(sesiones.cuantas).toBe(0);
  });
});

describe("con sesión", () => {
  it("el lector pide al demonio con el token de la persona; el navegador no lo ve", async () => {
    const c = await entrar();
    const r = await pedir("/kb/k/n", { headers: { Cookie: c } });
    expect(r.estado).toBe(200);
    expect(llegadas).toHaveLength(1);
    const auth = llegadas[0]?.headers.authorization ?? "";
    expect(p.dados).toContain(auth.replace(/^Bearer /, ""));
    expect(llegadas[0]?.headers.cookie).toBeUndefined();
    expect(JSON.stringify(r.headers) + r.cuerpo).not.toContain(auth.replace(/^Bearer /, ""));
  });
  it("muchas páginas, un solo token mientras vale; dos a la vez con él caducado, una renovación", async () => {
    const c = await entrar();
    await pedir("/kb/k/a", { headers: { Cookie: c } });
    await pedir("/kb/k/b", { headers: { Cookie: c } });
    expect(p.peticiones.filter((q) => q.campos["grant_type"] === "refresh_token")).toHaveLength(0);
    p.ahora += 14 * 60_000;
    await Promise.all([
      pedir("/kb/k/c", { headers: { Cookie: c } }),
      pedir("/kb/k/d", { headers: { Cookie: c } }),
    ]);
    expect(p.peticiones.filter((q) => q.campos["grant_type"] === "refresh_token")).toHaveLength(1);
    expect(p.maxEnVuelo).toBe(1);
  });
  it("sin sesión, /_/ lleva derecho a entrar (/_/entrar), sin una página con un enlace; sin cookie nueva", async () => {
    const r = await pedir("/_/");
    expect(r.estado).toBe(302);
    expect(r.headers["location"]).toBe("/_/entrar");
    expect(r.headers["set-cookie"]).toBeUndefined();
    expect(r.headers["cache-control"]).toMatch(/no-store/);
  });
  it("una renovación que ya no vale es como no tener sesión: a entrar, y de vuelta a la página", async () => {
    const c = await entrar();
    p.ahora += 14 * 60_000;
    p.errorToken = { estado: 400, error: "invalid_grant" };
    const r = await pedir("/kb/k/n", { headers: { Cookie: c } });
    expect(r.estado).toBe(302);
    // La sesión se acabó: entrar otra vez da otra, con su renovación (no es el bucle de un 401).
    expect(r.headers.location).toBe(`/_/entrar?a=${encodeURIComponent("/kb/k/n")}`);
    expect(sesiones.cuantas).toBe(0);
  });
  it("15 minutos sin actividad: se acaba, y su renovación se revoca", async () => {
    const c = await entrar();
    p.ahora += INACTIVA_MS + 1;
    const r = await pedir("/kb/k/n", { headers: { Cookie: c } });
    expect(r.estado).toBe(302);
    expect(llegadas).toEqual([]);
    await new Promise((ok) => setTimeout(ok, 20));
    expect(p.revocados).toHaveLength(1);
  });
  it("12 horas como mucho, aunque haya actividad", async () => {
    const c = await entrar();
    for (let t = 0; t < MAXIMA_MS; t += 10 * 60_000) {
      p.ahora += 10 * 60_000;
      expect(sesiones.de(valor(c)), `a los ${String(t / 60_000)} min`).not.toBeNull();
    }
    p.ahora += 10 * 60_000;
    expect(sesiones.de(valor(c))).toBeNull();
  });
  it("una cookie de sesión repetida, o desconocida, no es una sesión", async () => {
    const c = await entrar();
    const dos = await pedir("/kb/k/n", { headers: { Cookie: `${c}; ${c}` } });
    expect(dos.estado).toBe(302);
    const otra = await pedir("/kb/k/n", {
      headers: { Cookie: `${COOKIE_SESION}=${"a".repeat(43)}` },
    });
    expect(otra.estado).toBe(302);
    expect(llegadas).toEqual([]);
  });
});

describe("la raíz (/)", () => {
  it("sin sesión, a entrar; entrar sin página vuelve a la de inicio", async () => {
    await desmontar();
    await montar({}, undefined, "/kb/k/");
    for (const [ruta, metodo] of [
      ["/", "GET"],
      ["/?x=1", "GET"],
      ["/", "HEAD"],
    ] as const) {
      const r = await pedir(ruta, { metodo });
      expect(r.estado, `${metodo} ${ruta}`).toBe(302);
      expect(r.headers.location, `${metodo} ${ruta}`).toBe("/_/entrar");
      // Depende de la cookie: ninguna caché la guarda para otro.
      expect(r.headers["cache-control"]).toBe("private, no-store");
      expect(r.headers.vary).toBe("Cookie");
    }
    expect(refresco(await vueltaDe("/_/entrar"))).toBe("/kb/k/");
    // Con una cookie que no es de ninguna sesión, igual.
    const otra = await pedir("/", { headers: { Cookie: `${COOKIE_SESION}=${"x".repeat(43)}` } });
    expect(otra.headers.location).toBe("/_/entrar");
  });
  it("con sesión, a la de inicio (MAE_WEB_INICIO, o /_/ sin ella)", async () => {
    const c = await entrar();
    expect((await pedir("/", { headers: { Cookie: c } })).headers.location).toBe("/_/");
    await desmontar();
    await montar({}, undefined, "/kb/k/");
    const c2 = await entrar();
    const r = await pedir("/", { headers: { Cookie: c2 } });
    expect(r.estado).toBe(302);
    expect(r.headers.location).toBe("/kb/k/");
    expect(r.headers.vary).toBe("Cookie");
  });
  it("solo GET y HEAD: lo demás, como cualquier otra ruta", async () => {
    const r = await pedir("/", { metodo: "POST" });
    expect(r.estado).not.toBe(302);
    expect(r.headers.location).toBeUndefined();
  });
});

describe("la página de la sesión", () => {
  it("con MAE_WEB_INICIO, enlaza a él («Ir a la documentación»); sin él, no (el inicio es la misma página)", async () => {
    const c = await entrar();
    expect((await pedir("/_/", { headers: { Cookie: c } })).cuerpo).not.toContain(
      "Ir a la documentación",
    );
    await desmontar();
    await montar({}, undefined, "/kb/documentos/");
    const c2 = await entrar();
    expect((await pedir("/_/", { headers: { Cookie: c2 } })).cuerpo).toContain(
      '<a href="/kb/documentos/">Ir a la documentación</a>',
    );
  });
});

describe("salir", () => {
  async function csrf(c: string): Promise<string> {
    const r = await pedir("/_/", { headers: { Cookie: c } });
    return /name="csrf" value="([A-Za-z0-9_-]{43})"/.exec(r.cuerpo)?.[1] ?? "";
  }
  const formulario = (c: string, token: string, extra: Record<string, string> = {}) => ({
    metodo: "POST",
    headers: {
      Cookie: c,
      "Content-Type": "application/x-www-form-urlencoded",
      Origin: ORIGEN,
      "Sec-Fetch-Site": "same-origin",
      ...extra,
    },
    cuerpo: `csrf=${token}`,
  });

  it("la salida del proveedor va escapada en el refresco y en el enlace", async () => {
    p.descubrimiento["end_session_endpoint"] =
      `https://idp.example/application/o/mae-web/end-session/?a="b"&c=<d>;e='f'`;
    const c = await entrar();
    const r = await pedir("/_/salir", formulario(c, await csrf(c)));
    expect(r.estado).toBe(200);
    const escapada =
      "https://idp.example/application/o/mae-web/end-session/?a=&quot;b&quot;&amp;c=&lt;d&gt;;e=&#39;f&#39;";
    expect(r.cuerpo).toContain(`<meta http-equiv="refresh" content="0;url=${escapada}">`);
    expect(r.cuerpo).toContain(`<a href="${escapada}">`);
    expect(r.cuerpo).not.toMatch(/"b"|<d>|'f'/);
  });
  it("la página del formulario no pide no-referrer: con él, el navegador mandaría «Origin: null» y no se podría salir", async () => {
    const c = await entrar();
    const r = await pedir("/_/", { headers: { Cookie: c } });
    expect(r.estado).toBe(200);
    expect(r.headers["referrer-policy"]).toBe("same-origin");
    // Y un POST con «Origin: null» (lo que mandaría con no-referrer) sigue sin valer.
    const nulo = await pedir("/_/salir", formulario(c, await csrf(c), { Origin: "null" }));
    expect(nulo.estado).toBe(403);
    expect(sesiones.cuantas).toBe(1);
  });
  it("la CSP de /_/: nada se carga ni se conecta (default-src 'none', sin connect-src ni script-src); solo su formulario sale", async () => {
    // Un script en esta página no llega a la pasarela: el navegador corta el fetch antes de salir (se
    // vio en kb-espejo, que lo intentaba). Lo que se quiere de ella: el formulario de salir, nada más.
    const c = await entrar();
    const r = await pedir("/_/", { headers: { Cookie: c } });
    expect(r.estado).toBe(200);
    const csp = String(r.headers["content-security-policy"]);
    const directivas = new Map(
      csp.split(";").map((d) => {
        const [nombre = "", ...valores] = d.trim().split(/\s+/);
        return [nombre.toLowerCase(), valores.join(" ")] as const;
      }),
    );
    expect(directivas.get("default-src")).toBe("'none'");
    for (const suelta of [
      "connect-src",
      "script-src",
      "script-src-elem",
      "script-src-attr",
      "worker-src",
    ])
      expect(directivas.has(suelta), suelta).toBe(false);
    expect(directivas.get("form-action")).toBe("'self'");
    expect(directivas.get("frame-ancestors")).toBe("'none'");
    expect(directivas.get("base-uri")).toBe("'none'");
  });
  it("con todo en orden: borra la sesión, revoca su renovación y quita la cookie", async () => {
    const c = await entrar();
    const r = await pedir("/_/salir", formulario(c, await csrf(c)));
    // Sin redirección (Chromium la cortaría por form-action): una página que se refresca hacia la
    // salida del proveedor.
    expect(r.estado).toBe(200);
    expect(r.headers.location).toBeUndefined();
    expect(r.cuerpo).toContain(
      '<meta http-equiv="refresh" content="0;url=https://idp.example/application/o/mae-web/end-session/">',
    );
    expect(cookies(r).get(COOKIE_SESION)).toMatch(/Max-Age=0$/);
    expect(sesiones.cuantas).toBe(0);
    expect(p.revocados).toHaveLength(1);
    expect((await pedir("/kb/k/n", { headers: { Cookie: c } })).estado).toBe(302);
  });
  it.each([
    ["sin Origin", { Origin: "" }],
    ["con Origin: null", { Origin: "null" }],
    ["de otro origen", { Origin: "https://otro.example" }],
    ["de otro sitio (Sec-Fetch-Site)", { "Sec-Fetch-Site": "cross-site" }],
  ])("%s: rechazado, y la sesión sigue", async (_, extra) => {
    const c = await entrar();
    const f = formulario(c, await csrf(c), extra);
    if ((extra as Record<string, string>)["Origin"] === "")
      delete (f.headers as Record<string, string>)["Origin"];
    const r = await pedir("/_/salir", f);
    expect(r.estado).toBe(403);
    expect(sesiones.cuantas).toBe(1);
  });
  it("sin el token anti-CSRF, o con el de otra sesión: rechazado", async () => {
    const a = await entrar();
    const b = await entrar();
    expect((await pedir("/_/salir", formulario(a, ""))).estado).toBe(403);
    expect((await pedir("/_/salir", formulario(a, await csrf(b)))).estado).toBe(403);
    expect(sesiones.cuantas).toBe(2);
  });
  it("GET no sale", async () => {
    const c = await entrar();
    expect((await pedir("/_/salir", { headers: { Cookie: c } })).estado).toBe(405);
    expect(sesiones.cuantas).toBe(1);
  });
});

describe("al arrancar", () => {
  it("la vuelta tiene que ser la de este servidor, y el origen exacto", () => {
    const base = {
      demonio: new URL("http://127.0.0.1:1"),
      origen: ORIGEN,
      sesiones: { oidc: { ...CONFIG, vuelta: `${ORIGEN}/_/vuelta`, secreto: SECRETO } },
    };
    expect(() =>
      crearServidor({
        ...base,
        sesiones: { oidc: { ...base.sesiones.oidc, vuelta: "https://otro.example/_/vuelta" } },
      }),
    ).toThrow(/vuelta/);
    expect(() => crearServidor({ ...base, origen: `${ORIGEN}/` })).toThrow(/origen/);
    expect(() =>
      crearServidor({ ...base, sesiones: { oidc: { ...base.sesiones.oidc, secreto: "corto" } } }),
    ).toThrow(/secreto/);
  });
  it("con tls, el servidor habla TLS, y su origen tiene que ser https", async () => {
    const { clave, certificado } = crearCertificadoTls();
    const tls = { key: clave, cert: certificado };
    const http = "http://127.0.0.1:1";
    expect(() =>
      crearServidor({
        demonio: new URL("http://127.0.0.1:1"),
        origen: http,
        sesiones: { oidc: { ...CONFIG, vuelta: `${http}/_/vuelta`, secreto: SECRETO } },
        tls,
      }),
    ).toThrow(/https/);
    const o = "https://127.0.0.1:1";
    const { servidor: s } = crearServidor({
      demonio: new URL("http://127.0.0.1:1"),
      origen: o,
      sesiones: { oidc: { ...CONFIG, vuelta: `${o}/_/vuelta`, secreto: SECRETO } },
      tls,
    });
    await new Promise<void>((ok) => s.listen(0, "127.0.0.1", ok));
    try {
      const pt = (s.address() as AddressInfo).port;
      // Con el certificado como única autoridad: si no hablara TLS, o con otro, falla.
      const r = await new Promise<{ estado: number; donde: string | undefined }>((ok, mal) => {
        httpsGet(`https://127.0.0.1:${String(pt)}/_/`, { ca: certificado }, (res) => {
          res.resume();
          ok({ estado: res.statusCode ?? 0, donde: res.headers.location });
        }).on("error", mal);
      });
      // Sin sesión, derecho a entrar (y por TLS: si no lo hablara, no habría respuesta).
      expect(r).toEqual({ estado: 302, donde: "/_/entrar" });
    } finally {
      await new Promise((ok) => s.close(ok));
    }
  });
});

describe("lo que no se puede abusar", () => {
  it("el descubrimiento se pide una vez para todas las entradas", async () => {
    for (let i = 0; i < 3; i++) await pedir("/_/entrar");
    expect(p.peticiones.filter((q) => q.url.includes(".well-known"))).toHaveLength(1);
  });
  it("con las entradas a medias llenas, la nueva se rechaza (503) y las que había siguen", async () => {
    await desmontar();
    await montar({ maxEntradas: 2 });
    const a = await pedir("/_/entrar");
    await pedir("/_/entrar");
    const c = await pedir("/_/entrar");
    expect(c.estado).toBe(503);
    const { code, state } = p.autorizar(a.headers.location ?? "");
    const v = await pedir(`/_/vuelta?code=${code}&state=${state}`, {
      headers: { Cookie: `${COOKIE_ENTRADA}=${valor(cookies(a).get(COOKIE_ENTRADA))}` },
    });
    expect(v.estado).toBe(200);
  });
  const conTope = (maxEntradas: number, pedirAlProveedor = p.pedir) =>
    new Sesiones({
      oidc: { ...CONFIG, vuelta: `${ORIGEN}/_/vuelta`, secreto: SECRETO },
      dependencias: { pedir: pedirAlProveedor, ahora: () => p.ahora },
      maxEntradas,
    });
  it("entradas a la vez: nunca más que el tope", async () => {
    const s = conTope(2);
    const todas = await Promise.allSettled(Array.from({ length: 6 }, () => s.empezar()));
    expect(todas.map((r) => r.status)).toEqual([
      "fulfilled",
      "fulfilled",
      "rejected",
      "rejected",
      "rejected",
      "rejected",
    ]);
    await expect(s.empezar()).rejects.toBeInstanceOf(Lleno);
  });
  it("una entrada que falla al empezar no se queda con el sitio", async () => {
    let caido = true;
    const s = conTope(1, (...a) =>
      caido ? Promise.reject(new TypeError("caído")) : p.pedir(...a),
    );
    await expect(s.empezar()).rejects.toThrow();
    caido = false;
    await expect(s.empezar()).resolves.toHaveProperty("id");
  });
  it("una vuelta falsa (otro state) no gasta la entrada: la de verdad sigue valiendo", async () => {
    const e = await pedir("/_/entrar");
    const ce = `${COOKIE_ENTRADA}=${valor(cookies(e).get(COOKIE_ENTRADA))}`;
    const falsa = await pedir("/_/vuelta?code=x&state=otro", { headers: { Cookie: ce } });
    expect(falsa.estado).toBe(400);
    const { code, state } = p.autorizar(e.headers.location ?? "");
    const v = await pedir(`/_/vuelta?code=${code}&state=${state}`, { headers: { Cookie: ce } });
    expect(v.estado).toBe(200);
  });
  it("una persona, como mucho MAX_POR_PERSONA sesiones: sale la suya con menos actividad", async () => {
    const primera = await entrar();
    const demas: string[] = [];
    for (let i = 1; i < MAX_POR_PERSONA; i++) demas.push(await entrar());
    p.ahora += 1000;
    for (const c of demas) sesiones.de(valor(c));
    expect(sesiones.cuantas).toBe(MAX_POR_PERSONA);
    await entrar();
    expect(sesiones.cuantas).toBe(MAX_POR_PERSONA);
    expect(sesiones.de(valor(primera))).toBeNull();
    for (const c of demas) expect(sesiones.de(valor(c))).not.toBeNull();
  });
  it("con el servidor lleno, sale la sesión con menos actividad (de cualquiera)", async () => {
    await desmontar();
    await montar({ maxSesiones: 2 });
    p.sub = "a";
    const a = await entrar();
    p.sub = "b";
    const b = await entrar();
    p.ahora += 1000;
    sesiones.de(valor(a));
    p.sub = "c";
    await entrar();
    expect(sesiones.cuantas).toBe(2);
    expect(sesiones.de(valor(b))).toBeNull();
    expect(sesiones.de(valor(a))).not.toBeNull();
  });
  it("una sesión caducada sin barrer no sirve para salir con su token anti-CSRF", async () => {
    const c = await entrar();
    const r = await pedir("/_/", { headers: { Cookie: c } });
    const token = /name="csrf" value="([A-Za-z0-9_-]{43})"/.exec(r.cuerpo)?.[1] ?? "";
    p.ahora += INACTIVA_MS + 1;
    expect(sesiones.csrfValido(valor(c), token)).toBe(false);
  });
});

describe("una ruta de /_/ que no existe", () => {
  it("es la misma 404 que la del lector: no dice cuál, ni nada de la petición", async () => {
    const marca = "marca-de-la-peticion-7f3a";
    const r = await pedir(`/_/${marca}`);
    expect(r.estado).toBe(404);
    expect(r.cuerpo).toBe(NO_EXISTE);
    expect(r.cuerpo).not.toContain(marca);
  });
});

describe("quien escucha el fin de una sesión (alTerminar, el WebSocket del editor)", () => {
  it("se le avisa al salir y al caducar, con el id de esa sesión; y ya no, después de dejarlo", async () => {
    const avisos: string[] = [];
    const dejar = sesiones.alTerminar((id) => avisos.push(id));
    const id1 = (await entrar()).split("=")[1] ?? "";
    await sesiones.salir(id1);
    expect(avisos).toEqual([id1]);
    const id2 = (await entrar()).split("=")[1] ?? "";
    p.ahora += INACTIVA_MS + 1;
    sesiones.barrer();
    expect(avisos).toEqual([id1, id2]);
    dejar();
    const id3 = (await entrar()).split("=")[1] ?? "";
    await sesiones.salir(id3);
    expect(avisos).toEqual([id1, id2]);
  });
});

describe("las rutas del editor en el servidor (ws.ts, pasarela.ts)", () => {
  const EDITOR = "https://editor.example";
  const delEditor = (sesion: string) => ({
    Origin: EDITOR,
    "X-Mae-Web": "1",
    "Content-Type": "application/json",
    Cookie: sesion,
  });
  const consulta = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "kb/query.my_kbs" });
  /** La revisión (pasarela-revisiones.ts): un método de su lista, con su kb_id. */
  const revision = JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "kb/review.status",
    params: { kb_id: "demo", node_id: "n01" },
  });
  /** Una subida de un PDF: sus bytes y su Content-Digest. */
  const pdf = "%PDF-1.7\n%%EOF\n";
  const conPdf = (sesion: string) => ({
    ...delEditor(sesion),
    "Content-Type": "application/pdf",
    "Content-Digest": `sha-256=:${createHash("sha256").update(pdf).digest("base64")}:`,
  });
  /** Una subida a /ws: el estado con que contesta (sin el editor, 404). */
  function subir(): Promise<number> {
    return new Promise((ok, mal) => {
      const q = request({
        host: "127.0.0.1",
        port: puerto,
        path: "/ws",
        headers: {
          Connection: "Upgrade",
          Upgrade: "websocket",
          "Sec-WebSocket-Version": "13",
          // Una clave cualquiera (16 bytes en base64, RFC 6455); al azar, no un literal.
          "Sec-WebSocket-Key": randomBytes(16).toString("base64"),
          Origin: EDITOR,
        },
      });
      q.on("response", (r) => {
        r.resume();
        ok(r.statusCode ?? 0);
      });
      q.on("upgrade", (_r, s) => {
        s.destroy();
        ok(101);
      });
      q.on("error", mal);
      q.end();
    });
  }

  it("con la construcción del editor, sus páginas, del propio servidor y sin preguntar al demonio; sin ella, no", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mae-web-construccion-"));
    try {
      mkdirSync(join(dir, "src", "editor"), { recursive: true });
      writeFileSync(join(dir, "src", "editor", "app.html"), "<!doctype html><p>editor</p>");
      const r0 = await pedir("/_/editor/demo/");
      expect(r0.cuerpo).not.toContain("editor</p>");
      await desmontar();
      await montar({}, { origenes: [ORIGEN], construccion: dir });
      const cookie = await entrar();
      llegadas = [];
      const r = await pedir("/_/editor/demo/?editor=a", { headers: { Cookie: cookie } });
      expect(r.estado).toBe(200);
      expect(r.headers.vary).toBe("Cookie");
      expect(r.cuerpo).toBe("<!doctype html><p>editor</p>");
      expect(r.headers["content-security-policy"]).toBe(CSP_CARCASA);
      expect(llegadas).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("sin sesión, una página del editor lleva a entrar y de vuelta a ella; lo de /assets/, no", async () => {
    const dir = construccionDePrueba();
    try {
      mkdirSync(join(dir, "assets"));
      writeFileSync(join(dir, "assets", "app-abc.js"), "1");
      await desmontar();
      await montar({}, { origenes: [ORIGEN], construccion: dir });
      llegadas = [];
      const ruta = `/_/editor/demo/nodo/${encodeURIComponent("a b")}`;
      for (const metodo of ["GET", "HEAD"]) {
        const r = await pedir(`${ruta}?editor=a`, { metodo });
        expect(r.estado, metodo).toBe(302);
        expect(r.headers.location, metodo).toBe(`/_/entrar?a=${encodeURIComponent(ruta)}`);
        // Depende de la cookie: ninguna caché la guarda para otro.
        expect(r.headers["cache-control"], metodo).toBe("private, no-store");
        expect(r.headers.vary, metodo).toBe("Cookie");
        expect(r.cuerpo, metodo).toBe("");
      }
      // Con una cookie que no es de ninguna sesión, igual.
      const otra = await pedir(ruta, { headers: { Cookie: `${COOKIE_SESION}=${"x".repeat(43)}` } });
      expect(otra.estado).toBe(302);
      const a = await pedir("/assets/app-abc.js");
      expect(a.estado).toBe(200);
      expect(llegadas).toEqual([]);
      // Y de punta a punta: entrar desde ahí vuelve a esa misma página.
      expect(refresco(await vueltaDe(`/_/entrar?a=${encodeURIComponent(ruta)}`))).toBe(ruta);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("sin la opción editor, ni el ticket, ni la consulta, ni la identidad, ni /ws: 404, y nada al demonio", async () => {
    const c = await entrar();
    for (const ruta of [
      "/_/ws/ticket",
      "/_/kb/query",
      "/_/identity/challenge",
      "/_/identity/bind",
    ]) {
      const r = await pedir(ruta, { metodo: "POST", headers: delEditor(c), cuerpo: consulta });
      expect(r.estado).toBe(404);
    }
    expect(
      (await pedir("/_/kb/review", { metodo: "POST", headers: delEditor(c), cuerpo: revision }))
        .estado,
    ).toBe(404);
    expect(
      (await pedir("/_/kb/demo/blobs", { metodo: "POST", headers: conPdf(c), cuerpo: pdf })).estado,
    ).toBe(404);
    expect(await subir()).toBe(404);
    expect(llegadas).toEqual([]);
  });

  it("sin la opción editor, el 404 de una subida a un cliente que no cierra su lado: pasado el plazo, el servidor suelta el socket", async () => {
    const { respuesta, cliente } = await subidaMedioAbierta(puerto, "/ws");
    try {
      expect(respuesta).toMatch(/^HTTP\/1\.1 404 /);
      // El plazo es PLAZO_CIERRE_MS (2 s); sin él, el socket seguiría abierto.
      expect(await conexionesHasta(servidor, 0, PLAZO_CIERRE_MS + 3_000)).toBe(0);
    } finally {
      cliente.destroy();
    }
  });

  it("con ella, cada ruta llega al demonio con el token de la sesión de la cookie (y su HTML, un 502)", async () => {
    await desmontar();
    await montar({}, { origenes: [EDITOR] });
    const c = await entrar();
    for (const [ruta, demonio] of [
      ["/_/ws/ticket", "/ws/ticket"],
      ["/_/kb/query", "/"],
      ["/_/identity/challenge", "/identity/challenge"],
      ["/_/identity/bind", "/identity/bind"],
      ["/_/kb/review", "/"],
      ["/_/kb/demo/blobs", "/kb/demo/blobs"],
    ] as const) {
      llegadas = [];
      const r = await pedir(ruta, {
        metodo: "POST",
        headers: ruta.endsWith("/blobs") ? conPdf(c) : delEditor(c),
        cuerpo:
          ruta === "/_/kb/review"
            ? revision
            : ruta.endsWith("/blobs")
              ? pdf
              : ruta.startsWith("/_/identity/")
                ? "{}"
                : consulta,
      });
      // El demonio de prueba contesta HTML a todo: ni un ticket ni un objeto JSON.
      expect(r.estado).toBe(502);
      expect(llegadas.map((l) => l.url)).toEqual([demonio]);
      expect(llegadas[0]?.headers.authorization).toMatch(/^Bearer \S+$/);
      expect(llegadas[0]?.headers.cookie).toBeUndefined();
    }
    // Sin sesión, el servidor no pregunta al demonio.
    llegadas = [];
    const sin = await pedir("/_/kb/query", {
      metodo: "POST",
      headers: delEditor(""),
      cuerpo: consulta,
    });
    expect(sin.estado).toBe(401);
    expect(llegadas).toEqual([]);
  });
});

describe("la inactividad es de la persona: lo que la aplicación pide sola no alarga la sesión", () => {
  const EDITOR = "https://editor.example";
  const fondo = { actividad: false };
  const MIN = 60_000;

  it("solo con consultas de fondo, se acaba a los 15 minutos", async () => {
    const id = valor(await entrar());
    for (let i = 0; i < 3; i++) {
      p.ahora += 5 * MIN;
      // Viva, la consulta de fondo la da: la petición no se rompe.
      expect(sesiones.de(id, fondo)?.quien).toBeDefined();
    }
    p.ahora += 1;
    expect(sesiones.de(id, fondo)).toBeNull();
    expect(sesiones.cuantas).toBe(0);
  });

  it("una petición de la persona sí la alarga", async () => {
    const id = valor(await entrar());
    p.ahora += 14 * MIN;
    expect(sesiones.de(id)).not.toBeNull();
    p.ahora += 14 * MIN;
    expect(sesiones.de(id, fondo)).not.toBeNull();
  });

  /** Si, con `peticion` a los 10 minutos de entrar, la sesión sigue a los 20. */
  async function alarga(ruta: string, deMas: Record<string, string>): Promise<boolean> {
    await desmontar();
    await montar({}, { origenes: [EDITOR] });
    const c = await entrar();
    p.ahora += 10 * MIN;
    const r = await pedir(ruta, {
      metodo: "POST",
      headers: {
        Origin: EDITOR,
        "X-Mae-Web": "1",
        "Content-Type": "application/json",
        Cookie: c,
        ...deMas,
      },
      cuerpo: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "kb/query.my_kbs" }),
    });
    // La petición llegó al demonio de prueba: la de fondo se atiende igual.
    expect(r.estado).not.toBe(401);
    expect(llegadas.length).toBeGreaterThan(0);
    p.ahora += 10 * MIN;
    return sesiones.de(valor(c), fondo) !== null;
  }

  it.each(["/_/kb/query", "/_/ws/ticket"])(
    "%s: sin la cabecera cuenta; con X-Mae-Web-Fondo: 1, no",
    async (ruta) => {
      expect(await alarga(ruta, {})).toBe(true);
      expect(await alarga(ruta, { "X-Mae-Web-Fondo": "1" })).toBe(false);
    },
  );

  it("/_/yo: igual", async () => {
    await desmontar();
    await montar({}, { origenes: [EDITOR] });
    const c = await entrar();
    p.ahora += 10 * MIN;
    const r = await pedir("/_/yo", {
      headers: { "X-Mae-Web": "1", "X-Mae-Web-Fondo": "1", Cookie: c },
    });
    expect(r.estado).toBe(200);
    p.ahora += 10 * MIN;
    expect(sesiones.de(valor(c), fondo)).toBeNull();
  });

  it("la subida a /ws (la abre el SharedWorker solo) no cuenta", async () => {
    await desmontar();
    await montar({}, { origenes: [EDITOR] });
    const c = await entrar();
    p.ahora += 10 * MIN;
    const estado = await new Promise<number>((ok, mal) => {
      const q = request({
        host: "127.0.0.1",
        port: puerto,
        path: "/ws",
        headers: {
          Connection: "Upgrade",
          Upgrade: "websocket",
          "Sec-WebSocket-Version": "13",
          "Sec-WebSocket-Key": randomBytes(16).toString("base64"),
          "Sec-WebSocket-Protocol": `mae.v1, mae.ticket.${"T".repeat(43)}`,
          Origin: EDITOR,
          Cookie: c,
        },
      });
      q.on("response", (r) => {
        r.resume();
        ok(r.statusCode ?? 0);
      });
      q.on("error", mal);
      q.end();
    });
    // Pasó de la sesión al demonio de prueba, que no sube: 502.
    expect(estado).toBe(502);
    p.ahora += 10 * MIN;
    expect(sesiones.de(valor(c), fondo)).toBeNull();
  });
});
