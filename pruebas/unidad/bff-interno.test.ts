// SPDX-License-Identifier: GPL-3.0-or-later
// La salud y las métricas (src/servicio/bff/interno.ts; docs/despliegue.org): el texto de Prometheus,
// la sonda del demonio (una pregunta cada tanto, y una sola a la vez), el puerto interno (rutas, token,
// parada) y lo que mide el servidor del puerto público. Sin red: el demonio es uno de mentira en
// 127.0.0.1, o un fetch de mentira.
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, request, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import {
  CLASES,
  CUBETAS,
  FAMILIAS,
  crearInterno,
  crearMetricas,
  crearSonda,
  familia,
  type Medidas,
  type Sonda,
} from "../../src/servicio/bff/interno.ts";
import { crearServidor } from "../../src/servicio/bff/servidor.ts";

const PROCESO = () => ({ memoriaResidente: 1234, heapUsado: 56, inicio: 1_700_000_000 });
const MEDIDAS: Medidas = { sesiones: 3, websockets: 2, registroPerdidas: 0 };
// Al azar en cada pasada: un literal con forma de secreto lo marca gitleaks.
const TOKEN = randomBytes(24).toString("base64url");

/** Las muestras del texto: nombre{etiquetas} → valor. Falla si una línea no es del formato. */
function muestras(texto: string): Map<string, number> {
  expect(texto.endsWith("\n")).toBe(true);
  const m = new Map<string, number>();
  for (const l of texto.slice(0, -1).split("\n")) {
    if (l.startsWith("# HELP ") || l.startsWith("# TYPE ")) continue;
    const r = /^([a-z_]+(?:\{[a-z_]+="[^"\\\n]*"(?:,[a-z_]+="[^"\\\n]*")*\})?) (\S+)$/.exec(l);
    expect(r, l).not.toBeNull();
    const [, clave = "", valor = ""] = r ?? [];
    expect(m.has(clave), `repetida: ${clave}`).toBe(false);
    m.set(clave, valor === "+Inf" ? Infinity : Number(valor));
  }
  return m;
}

describe("las métricas", () => {
  it("todas las series desde el arranque, a cero; cada nombre con su HELP y su TYPE", () => {
    const t = crearMetricas({ version: "abc123", proceso: PROCESO }).texto(MEDIDAS, true);
    const m = muestras(t);
    expect(m.get('mae_web_info{version="abc123"}')).toBe(1);
    for (const c of CLASES) {
      for (const f of FAMILIAS)
        expect(m.get(`mae_web_peticiones_total{clase="${c}",codigo="${f}"}`)).toBe(0);
      expect(m.get(`mae_web_peticion_segundos_bucket{clase="${c}",le="+Inf"}`)).toBe(0);
      expect(m.get(`mae_web_peticion_segundos_count{clase="${c}"}`)).toBe(0);
    }
    expect(m.get("mae_web_sesiones")).toBe(3);
    expect(m.get("mae_web_websockets")).toBe(2);
    expect(m.get("mae_web_registro_perdidas_total")).toBe(0);
    expect(m.get("mae_web_demonio_listo")).toBe(1);
    expect(m.get("process_resident_memory_bytes")).toBe(1234);
    expect(m.get("process_start_time_seconds")).toBe(1_700_000_000);
    const nombres = new Set([...m.keys()].map((k) => k.split("{")[0]));
    for (const n of nombres) {
      const base = n?.replace(/_(bucket|sum|count)$/, "") ?? "";
      expect(t, n).toContain(`# HELP ${base} `);
      expect(t, n).toContain(`# TYPE ${base} `);
    }
  });

  it("una petición cuenta en su clase y su familia, y en las cubetas desde la suya", () => {
    const met = crearMetricas({ version: "v", proceso: PROCESO });
    met.peticion("lector", 302, 0.07);
    met.peticion("lector", 404, 0.004);
    met.peticion("pasarela", null, 12);
    const m = muestras(met.texto(MEDIDAS, null));
    expect(m.get('mae_web_peticiones_total{clase="lector",codigo="3xx"}')).toBe(1);
    expect(m.get('mae_web_peticiones_total{clase="lector",codigo="4xx"}')).toBe(1);
    expect(m.get('mae_web_peticiones_total{clase="pasarela",codigo="cortada"}')).toBe(1);
    const b = (c: string, le: string) =>
      m.get(`mae_web_peticion_segundos_bucket{clase="${c}",le="${le}"}`);
    // 0,004 cae desde 0,005; 0,07, desde 0,1. Acumuladas, como pide el formato.
    expect(b("lector", "0.005")).toBe(1);
    expect(b("lector", "0.05")).toBe(1);
    expect(b("lector", "0.1")).toBe(2);
    expect(b("lector", "10")).toBe(2);
    expect(b("lector", "+Inf")).toBe(2);
    // 12 s pasa de la última: solo en +Inf.
    expect(b("pasarela", String(CUBETAS[CUBETAS.length - 1]))).toBe(0);
    expect(b("pasarela", "+Inf")).toBe(1);
    expect(m.get('mae_web_peticion_segundos_sum{clase="lector"}')).toBeCloseTo(0.074, 9);
    expect(m.get('mae_web_peticion_segundos_count{clase="lector"}')).toBe(2);
    // Sin sonda todavía, ni sin registro, esas series no salen (no se inventa un valor).
    expect(m.has("mae_web_demonio_listo")).toBe(false);
    expect(
      muestras(met.texto({ ...MEDIDAS, registroPerdidas: null }, false)).has(
        "mae_web_registro_perdidas_total",
      ),
    ).toBe(false);
  });

  it("las cubetas son crecientes, y un tiempo negativo o no finito cuenta como 0", () => {
    expect([...CUBETAS]).toEqual([...CUBETAS].sort((a, b) => a - b));
    const met = crearMetricas({ version: "v", proceso: PROCESO });
    met.peticion("raiz", 200, -1);
    met.peticion("raiz", 200, Number.NaN);
    const m = muestras(met.texto(MEDIDAS, null));
    expect(m.get('mae_web_peticion_segundos_bucket{clase="raiz",le="0.005"}')).toBe(2);
    expect(m.get('mae_web_peticion_segundos_sum{clase="raiz"}')).toBe(0);
  });

  it("la familia del código", () => {
    expect(familia(null)).toBe("cortada");
    expect(familia(101)).toBe("1xx");
    expect(familia(200)).toBe("2xx");
    expect(familia(399)).toBe("3xx");
    expect(familia(400)).toBe("4xx");
    expect(familia(503)).toBe("5xx");
  });

  it("una versión que rompería el texto no se admite", () => {
    for (const v of ['a"b', "a\nb", "a b", ""])
      expect(() => crearMetricas({ version: v, proceso: PROCESO }), v).toThrow();
  });
});

/** Un fetch de mentira que contesta lo que se le diga, y cuenta. */
function demonioDeMentira() {
  const d = {
    llamadas: 0,
    urls: [] as string[],
    estado: 200,
    fallar: false,
    pendientes: [] as (() => void)[],
    retener: false,
    pedir: (async (url: URL | RequestInfo) => {
      d.llamadas++;
      d.urls.push(url instanceof URL ? url.href : typeof url === "string" ? url : url.url);
      if (d.retener) await new Promise<void>((ok) => d.pendientes.push(ok));
      if (d.fallar) throw new TypeError("fetch failed");
      return new Response('{"status":"ok"}', { status: d.estado });
    }) as typeof fetch,
  };
  return d;
}

describe("la sonda del demonio", () => {
  it("pregunta a /api/health del demonio; 200 es listo, otro código o un fallo no", async () => {
    let t = 0;
    const d = demonioDeMentira();
    const s = crearSonda({
      demonio: new URL("https://mae.example:8443"),
      ahora: () => t,
      pedir: d.pedir,
    });
    expect(await s.listo()).toBe(true);
    expect(d.urls).toEqual(["https://mae.example:8443/api/health"]);
    t += 10_000;
    d.estado = 503;
    expect(await s.listo()).toBe(false);
    t += 10_000;
    d.estado = 302;
    expect(await s.listo()).toBe(false);
    t += 10_000;
    d.fallar = true;
    expect(await s.listo()).toBe(false);
  });

  it("dentro del intervalo no vuelve a preguntar; pasado, sí", async () => {
    let t = 0;
    const d = demonioDeMentira();
    const s = crearSonda({
      demonio: new URL("https://m.example"),
      ahora: () => t,
      pedir: d.pedir,
      cadaMs: 5000,
    });
    await s.listo();
    t = 4999;
    d.estado = 503;
    expect(await s.listo()).toBe(true);
    expect(d.llamadas).toBe(1);
    t = 5000;
    expect(await s.listo()).toBe(false);
    expect(d.llamadas).toBe(2);
  });

  it("las que llegan mientras pregunta esperan esa misma respuesta: una sola llamada", async () => {
    const d = demonioDeMentira();
    d.retener = true;
    const s = crearSonda({ demonio: new URL("https://m.example"), ahora: () => 0, pedir: d.pedir });
    const a = s.listo();
    const b = s.listo();
    const c = s.listo();
    await Promise.resolve();
    expect(d.llamadas).toBe(1);
    for (const ok of d.pendientes.splice(0)) ok();
    expect(await Promise.all([a, b, c])).toEqual([true, true, true]);
    expect(d.llamadas).toBe(1);
  });
});

let servidores: Server[] = [];
afterEach(async () => {
  for (const s of servidores) {
    s.closeAllConnections();
    await new Promise((ok) => s.close(ok));
  }
  servidores = [];
});

async function escuchar(s: Server): Promise<number> {
  servidores.push(s);
  await new Promise<void>((ok) => s.listen(0, "127.0.0.1", ok));
  return (s.address() as AddressInfo).port;
}

function pedirA(
  puerto: number,
  ruta: string,
  o: { metodo?: string; headers?: Record<string, string> } = {},
): Promise<{ estado: number; headers: IncomingMessage["headers"]; cuerpo: string }> {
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
      (r) => {
        let cuerpo = "";
        r.on("data", (b: Buffer) => (cuerpo += b.toString()));
        r.on("end", () => {
          ok({ estado: r.statusCode ?? 0, headers: r.headers, cuerpo });
        });
      },
    );
    q.on("error", mal);
    q.end();
  });
}

/** Una sonda fija, que cuenta cuántas veces se le pregunta. */
function sondaFija(listo: boolean): Sonda & { veces: number } {
  const s = {
    veces: 0,
    listo: () => {
      s.veces++;
      return Promise.resolve(listo);
    },
  };
  return s;
}

describe("el puerto interno", () => {
  const interno = (o: { token?: string; listo?: boolean; parando?: () => boolean } = {}) => {
    const sonda = sondaFija(o.listo ?? true);
    const h = crearInterno({
      metricas: crearMetricas({ version: "v1", proceso: PROCESO }),
      medidas: () => MEDIDAS,
      sonda,
      ...(o.token === undefined ? {} : { token: o.token }),
      parando: o.parando ?? (() => false),
    });
    return { servidor: createServer(h), sonda };
  };

  it("/salud/vivo: 200, sin preguntar al demonio; sin caché", async () => {
    const { servidor, sonda } = interno({ listo: false });
    const p = await escuchar(servidor);
    const r = await pedirA(p, "/salud/vivo");
    expect(r.estado).toBe(200);
    expect(JSON.parse(r.cuerpo)).toEqual({ vivo: true });
    expect(r.headers["cache-control"]).toBe("no-store");
    expect(r.headers["x-content-type-options"]).toBe("nosniff");
    expect(sonda.veces).toBe(0);
  });

  it("/salud/listo: lo que diga la sonda; al parar, 503 sin preguntar", async () => {
    let parando = false;
    const bien = interno({ listo: true, parando: () => parando });
    const p = await escuchar(bien.servidor);
    expect((await pedirA(p, "/salud/listo")).estado).toBe(200);
    parando = true;
    const r = await pedirA(p, "/salud/listo");
    expect(r.estado).toBe(503);
    expect(JSON.parse(r.cuerpo)).toEqual({ listo: false });
    expect(bien.sonda.veces).toBe(1);
    const mal = interno({ listo: false });
    expect((await pedirA(await escuchar(mal.servidor), "/salud/listo")).estado).toBe(503);
  });

  it("/metricas sin token configurado: el texto de Prometheus, con la última sonda", async () => {
    const { servidor } = interno({ listo: false });
    const r = await pedirA(await escuchar(servidor), "/metricas");
    expect(r.estado).toBe(200);
    expect(r.headers["content-type"]).toBe("text/plain; version=0.0.4; charset=utf-8");
    expect(muestras(r.cuerpo).get("mae_web_demonio_listo")).toBe(0);
  });

  it("/metricas con token: sin él, con otro, con otra forma o con uno más largo, 401; con él (Bearer, en cualquier caja), 200", async () => {
    const { servidor } = interno({ token: TOKEN });
    const p = await escuchar(servidor);
    // Otro token del mismo largo: el último carácter, cambiado por uno que seguro es otro (el token es
    // al azar, y acaba en «x» una vez de cada 64: con una «x» fija, ese caso sería el token mismo).
    const otro = TOKEN.slice(0, -1) + (TOKEN.endsWith("x") ? "y" : "x");
    expect(otro).not.toBe(TOKEN);
    const casos: (Record<string, string> | undefined)[] = [
      undefined,
      { Authorization: `Bearer ${otro}` },
      { Authorization: `Bearer ${TOKEN}x` },
      { Authorization: `Bearer  ${TOKEN}` },
      { Authorization: `Basic ${TOKEN}` },
      // Otro esquema del mismo largo que «Bearer »: sin mirar el esquema, el resto sería el token.
      { Authorization: `Digest ${TOKEN}` },
      { Authorization: TOKEN },
    ];
    for (const headers of casos) {
      const r = await pedirA(p, "/metricas", headers === undefined ? {} : { headers });
      expect(r.estado, JSON.stringify(headers)).toBe(401);
      expect(r.headers["www-authenticate"]).toBe("Bearer");
      expect(r.cuerpo).toBe("");
    }
    const r = await pedirA(p, "/metricas", { headers: { Authorization: `Bearer ${TOKEN}` } });
    expect(r.estado).toBe(200);
    // El esquema no distingue mayúsculas (RFC 7235 §2.1).
    const minusculas = await pedirA(p, "/metricas", {
      headers: { Authorization: `bearer ${TOKEN}` },
    });
    expect(minusculas.estado).toBe(200);
    expect(r.cuerpo).toContain("mae_web_info");
    // La salud no lo pide (la comprobación de la imagen no lleva credenciales).
    expect((await pedirA(p, "/salud/vivo")).estado).toBe(200);
  });

  it("otros métodos, 405; otras rutas, 404; HEAD, sin cuerpo", async () => {
    const { servidor } = interno();
    const p = await escuchar(servidor);
    const post = await pedirA(p, "/metricas", { metodo: "POST" });
    expect(post.estado).toBe(405);
    expect(post.headers.allow).toBe("GET, HEAD");
    for (const ruta of ["/", "/salud", "/salud/vivo/", "/metricas/x", "/kb/x/"])
      expect((await pedirA(p, ruta)).estado, ruta).toBe(404);
    const head = await pedirA(p, "/metricas", { metodo: "HEAD" });
    expect(head.estado).toBe(200);
    expect(head.cuerpo).toBe("");
    expect(Number(head.headers["content-length"])).toBeGreaterThan(0);
  });
});

describe("lo que mide el servidor", () => {
  /** Un demonio de mentira que solo contesta su salud. */
  async function demonioSano(): Promise<number> {
    return escuchar(
      createServer((req, res) => {
        res.writeHead(req.url === "/api/health" ? 200 : 404, { "Content-Length": "0" });
        res.end();
      }),
    );
  }

  const servidorCon = (
    pd: number,
    interno?: { version: string },
    pedir?: NonNullable<Parameters<typeof crearServidor>[0]["sesiones"]["dependencias"]>["pedir"],
  ) =>
    crearServidor({
      demonio: new URL(`http://127.0.0.1:${String(pd)}`),
      origen: "https://servidor.example",
      sesiones: {
        oidc: {
          emisor: "https://idp.invalid/application/o/mae-web/",
          cliente: "mae-web",
          audienciaDemonio: "https://demonio.invalid",
          vuelta: "https://servidor.example/_/vuelta",
          secreto: "un-secreto-de-prueba-bastante-largo",
        },
        ...(pedir === undefined ? {} : { dependencias: { pedir } }),
      },
      ...(interno === undefined ? {} : { interno }),
    });

  it("cuenta cada petición del puerto público por quién contestó; el demonio, listo", async () => {
    const pd = await demonioSano();
    const s = servidorCon(pd, { version: "v1" });
    const p = await escuchar(s.servidor);
    expect(s.atenderInterno).not.toBeNull();
    const pi = await escuchar(createServer(s.atenderInterno ?? (() => undefined)));
    // Sin sesión, las tres llevan a entrar: «/» (raíz), /_/ (sesión) y /kb/x/ (lector).
    expect((await pedirA(p, "/")).estado).toBe(302);
    expect((await pedirA(p, "/_/")).estado).toBe(302);
    expect((await pedirA(p, "/kb/x/")).estado).toBe(302);
    const m = muestras((await pedirA(pi, "/metricas")).cuerpo);
    expect(m.get('mae_web_peticiones_total{clase="raiz",codigo="3xx"}')).toBe(1);
    expect(m.get('mae_web_peticiones_total{clase="sesion",codigo="3xx"}')).toBe(1);
    expect(m.get('mae_web_peticiones_total{clase="lector",codigo="3xx"}')).toBe(1);
    const total = [...m]
      .filter(([k]) => k.startsWith("mae_web_peticiones_total"))
      .reduce((a, [, v]) => a + v, 0);
    expect(total).toBe(3);
    expect(m.get("mae_web_demonio_listo")).toBe(1);
    expect(m.get("mae_web_sesiones")).toBe(0);
    expect(m.get("mae_web_websockets")).toBe(0);
  });

  it("una petición cuya conexión se corta antes de la respuesta cuenta como «cortada»", async () => {
    const pd = await demonioSano();
    // El proveedor no contesta nunca: /_/entrar se queda esperándolo.
    const s = servidorCon(pd, { version: "v1" }, () => new Promise(() => undefined));
    const p = await escuchar(s.servidor);
    const pi = await escuchar(createServer(s.atenderInterno ?? (() => undefined)));
    // Cuando el servidor ve cerrarse la respuesta (este oyente va detrás del suyo: ya contó).
    const cerrada = new Promise<void>((ok) => {
      s.servidor.once("request", (_req, res: import("node:http").ServerResponse) => {
        res.once("close", () => {
          ok();
        });
      });
    });
    const q = request({ host: "127.0.0.1", port: p, path: "/_/entrar", agent: false });
    q.on("error", () => undefined);
    q.end();
    s.servidor.once("request", () => {
      q.destroy();
    });
    await cerrada;
    const m = muestras((await pedirA(pi, "/metricas")).cuerpo);
    expect(m.get('mae_web_peticiones_total{clase="sesion",codigo="cortada"}')).toBe(1);
    expect(m.get('mae_web_peticiones_total{clase="sesion",codigo="2xx"}')).toBe(0);
  });

  it("el puerto público no sirve la salud ni las métricas", async () => {
    const pd = await demonioSano();
    const s = servidorCon(pd, { version: "v1" });
    const p = await escuchar(s.servidor);
    for (const ruta of ["/metricas", "/salud/vivo", "/salud/listo"]) {
      const r = await pedirA(p, ruta);
      expect(r.cuerpo, ruta).not.toContain("mae_web_");
      expect(r.cuerpo, ruta).not.toContain('"vivo"');
      expect(r.cuerpo, ruta).not.toContain('"listo"');
    }
  });

  it("al parar, /salud/listo dice 503", async () => {
    const pd = await demonioSano();
    const s = servidorCon(pd, { version: "v1" });
    await escuchar(s.servidor);
    const pi = await escuchar(createServer(s.atenderInterno ?? (() => undefined)));
    expect((await pedirA(pi, "/salud/listo")).estado).toBe(200);
    s.cerrar();
    expect((await pedirA(pi, "/salud/listo")).estado).toBe(503);
  });

  it("sin `interno`, nada que atender", async () => {
    const pd = await demonioSano();
    expect(servidorCon(pd).atenderInterno).toBeNull();
  });
});

/** La orden de la comprobación de salud del Dockerfile (HEALTHCHECK … CMD [...]), tal cual. */
function ordenDeSalud(): string[] {
  const dockerfile = readFileSync(new URL("../../Dockerfile", import.meta.url), "utf8");
  const m = /^HEALTHCHECK[^\n]*\\\n\s*CMD (\[.*\])$/m.exec(dockerfile);
  if (m?.[1] === undefined) throw new Error("el Dockerfile no tiene un HEALTHCHECK … CMD [...]");
  return JSON.parse(m[1]) as string[];
}

/** La salida de la comprobación de salud contra el puerto interno `p` de 127.0.0.1. */
function salud(p: number): Promise<number> {
  const [orden, ...args] = ordenDeSalud();
  expect(orden).toBe("node");
  return new Promise((ok) => {
    execFile(
      process.execPath,
      args,
      {
        env: { PATH: process.env["PATH"] ?? "", MAE_WEB_INTERNO_PUERTO: String(p) },
        timeout: 10_000,
      },
      (e) => {
        ok(e === null ? 0 : typeof e.code === "number" ? e.code : -1);
      },
    );
  });
}

// La comprobación de salud de la imagen pide /salud/vivo al puerto interno. Aquí se ve en cada
// pull request, sin construir la imagen (el trabajo imagen solo corre cuando cambia el
// Dockerfile): contra lo que contesta interno.ts de verdad, y contra otro que contesta 200 con otra cosa.
describe("la comprobación de salud del Dockerfile", () => {
  it("da sano al puerto interno, y no a otro que contesta 200 con otra cosa, ni a nadie", async () => {
    const h = crearInterno({
      metricas: crearMetricas({ version: "v1", proceso: PROCESO }),
      medidas: () => MEDIDAS,
      // El demonio, caído: la imagen sigue sana (vivo no es listo).
      sonda: sondaFija(false),
      parando: () => false,
    });
    expect(await salud(await escuchar(createServer(h)))).toBe(0);
    const otro = createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end("{}");
    });
    expect(await salud(await escuchar(otro))).toBe(1);
    // Un puerto donde no escucha nadie (el de un servidor ya cerrado).
    const cerrado = createServer();
    await new Promise<void>((ok) => cerrado.listen(0, "127.0.0.1", ok));
    const p = (cerrado.address() as AddressInfo).port;
    await new Promise((ok) => cerrado.close(ok));
    expect(await salud(p)).toBe(1);
  });
});
