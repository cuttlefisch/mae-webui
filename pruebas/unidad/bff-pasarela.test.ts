// SPDX-License-Identifier: GPL-3.0-or-later
// Lo que el editor pide al demonio por HTTP a través del servidor (src/servicio/bff/pasarela.ts; ADR-0005,
// enmienda del 2026-11-21), contra un demonio de prueba que apunta lo que le llega: qué se rechaza sin
// preguntarle, qué le llega (el token de la persona, el Origin, el cuerpo vuelto a escribir) y qué vuelve
// al navegador (solo un objeto JSON, con su estado, y nada de sus cabeceras).
import { createServer, request, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FuenteDeSesiones } from "../../src/servicio/bff/guardas.ts";
import { METODOS_CONSULTA, crearPasarela } from "../../src/servicio/bff/pasarela.ts";
import type { SesionViva } from "../../src/servicio/sesion/sesiones.ts";

const ORIGEN = "https://editor.example";
const MY_KBS = { jsonrpc: "2.0", id: 1, method: "kb/query.my_kbs", params: {} };

interface Pedido {
  metodo: string;
  ruta: string;
  cabeceras: IncomingMessage["headers"];
  cuerpo: string;
}
interface Contestacion {
  estado: number;
  cabeceras: Record<string, string>;
  cuerpo: string;
}

let pedidos: Pedido[];
let contestar: (p: Pedido) => Contestacion;
let demonio: Server;
let urlDemonio: URL;
let vivas: Map<string, { sub: string; token: string | null; nombre?: string }>;
let bff: Server;
let puertoBff = 0;

const sesiones: FuenteDeSesiones = {
  de(id: string | null): SesionViva | null {
    const v = id === null ? undefined : vivas.get(id);
    if (v === undefined) return null;
    return {
      quien: {
        sub: v.sub,
        grupos: [],
        ...(v.nombre === undefined ? {} : { nombre: v.nombre }),
      },
      csrf: `csrf-de-${v.sub}`,
      token: () => Promise.resolve(v.token),
    };
  },
  alTerminar: () => () => undefined,
};

function json(estado: number, cuerpo: unknown, mas: Record<string, string> = {}): Contestacion {
  return {
    estado,
    cabeceras: { "Content-Type": "application/json", ...mas },
    cuerpo: JSON.stringify(cuerpo),
  };
}

async function montar(peticionesPorMinuto?: number): Promise<void> {
  const p = crearPasarela({
    demonio: urlDemonio,
    emisor: "https://idp.example/o/mae-web/",
    audiencia: "https://demonio.example:9475",
    origenes: [ORIGEN],
    firmar: ["kb-firma"],
    sesiones,
    idDeSesion: (req) => /(?:^|;\s*)s=([^;]+)/.exec(req.headers.cookie ?? "")?.[1] ?? null,
    ...(peticionesPorMinuto === undefined ? {} : { peticionesPorMinuto }),
  });
  bff = createServer((req, res) => {
    if (!p.atender(req, res)) res.writeHead(404).end();
  });
  await new Promise<void>((ok) => bff.listen(0, "127.0.0.1", ok));
  puertoBff = (bff.address() as AddressInfo).port;
}
function cerrar(s: Server): Promise<void> {
  s.closeAllConnections();
  return new Promise((ok) =>
    s.close(() => {
      ok();
    }),
  );
}

beforeEach(async () => {
  pedidos = [];
  contestar = () => json(200, { jsonrpc: "2.0", id: 1, result: { kbs: ["a"] } });
  demonio = createServer((req, res) => {
    const trozos: Buffer[] = [];
    req.on("data", (t: Buffer) => trozos.push(t));
    req.on("end", () => {
      const p: Pedido = {
        metodo: req.method ?? "",
        ruta: req.url ?? "",
        cabeceras: req.headers,
        cuerpo: Buffer.concat(trozos).toString("utf8"),
      };
      pedidos.push(p);
      const c = contestar(p);
      if (c.estado === 0) return; // no contesta: se corta abajo
      if (c.estado < 0) {
        // Empieza a contestar y corta a medias: las cabeceras y parte del cuerpo prometido.
        res.writeHead(-c.estado, { ...c.cabeceras, "Content-Length": "1000" });
        res.write(c.cuerpo, () => {
          res.socket?.destroy();
        });
        return;
      }
      res.writeHead(c.estado, c.cabeceras).end(c.cuerpo);
    });
  });
  await new Promise<void>((ok) => demonio.listen(0, "127.0.0.1", ok));
  urlDemonio = new URL(`http://127.0.0.1:${String((demonio.address() as AddressInfo).port)}`);
  vivas = new Map([
    ["s1", { sub: "persona-1", token: "token-1" }],
    ["s2", { sub: "persona-2", token: "token-2" }],
  ]);
  await montar();
});
afterEach(async () => {
  await cerrar(bff);
  await cerrar(demonio);
});

/** Un POST como lo hace el editor (o con lo que se cambie). */
function pedir(
  ruta: string,
  cuerpo: string | Buffer,
  o: { metodo?: string; cabeceras?: Record<string, string | null> } = {},
): Promise<{ estado: number; cuerpo: string; cabeceras: IncomingMessage["headers"] }> {
  const base: Record<string, string | null> = {
    Origin: ORIGEN,
    Cookie: "s=s1",
    "X-Mae-Web": "1",
    "Sec-Fetch-Site": "same-origin",
    "Content-Type": "application/json",
    ...o.cabeceras,
  };
  const cabeceras: Record<string, string> = {};
  for (const [k, v] of Object.entries(base)) if (v !== null) cabeceras[k] = v;
  return new Promise((ok, mal) => {
    const q = request(
      {
        host: "127.0.0.1",
        port: puertoBff,
        path: ruta,
        method: o.metodo ?? "POST",
        headers: cabeceras,
      },
      (r) => {
        const trozos: Buffer[] = [];
        r.on("data", (t: Buffer) => trozos.push(t));
        r.on("end", () => {
          ok({
            estado: r.statusCode ?? 0,
            cuerpo: Buffer.concat(trozos).toString("utf8"),
            cabeceras: r.headers,
          });
        });
      },
    );
    q.on("error", mal);
    q.end(cuerpo);
  });
}
const consulta = (c: unknown = MY_KBS, o?: Parameters<typeof pedir>[2]) =>
  pedir("/_/kb/query", JSON.stringify(c), o);

describe("lo que llega al demonio", () => {
  it("kb/query.my_kbs: a POST /, con el token de la persona y el Origin, sin la cookie", async () => {
    const r = await consulta();
    expect(r.estado).toBe(200);
    expect(JSON.parse(r.cuerpo)).toEqual({ jsonrpc: "2.0", id: 1, result: { kbs: ["a"] } });
    expect(pedidos).toHaveLength(1);
    const p = pedidos[0];
    expect(p?.metodo).toBe("POST");
    expect(p?.ruta).toBe("/");
    expect(p?.cabeceras.authorization).toBe("Bearer token-1");
    expect(p?.cabeceras.origin).toBe(ORIGEN);
    expect(p?.cabeceras.cookie).toBeUndefined();
    expect(p?.cabeceras["x-mae-web"]).toBeUndefined();
    expect(JSON.parse(p?.cuerpo ?? "")).toEqual(MY_KBS);
  });

  it("el token es el de la sesión de la cookie, no otro", async () => {
    await consulta(MY_KBS, { cabeceras: { Cookie: "s=s2" } });
    expect(pedidos[0]?.cabeceras.authorization).toBe("Bearer token-2");
  });

  it("/_/identity/challenge y /_/identity/bind: a las mismas rutas del demonio", async () => {
    for (const ruta of ["/identity/challenge", "/identity/bind"]) {
      const r = await pedir(`/_${ruta}`, JSON.stringify({ public_key: "k" }));
      expect(r.estado).toBe(200);
    }
    expect(pedidos.map((p) => p.ruta)).toEqual(["/identity/challenge", "/identity/bind"]);
    expect(pedidos.every((p) => p.cabeceras.authorization === "Bearer token-1")).toBe(true);
  });

  it("el cuerpo va vuelto a escribir: con claves repetidas, el demonio ve solo el método comprobado", async () => {
    // JSON.parse se queda con la última; un lector que se quedara con la primera vería otro método.
    const crudo = '{"jsonrpc":"2.0","id":1,"method":"kb/query.delete","method":"kb/query.my_kbs"}';
    const r = await pedir("/_/kb/query", crudo);
    expect(r.estado).toBe(200);
    expect(pedidos[0]?.cuerpo).toBe('{"jsonrpc":"2.0","id":1,"method":"kb/query.my_kbs"}');
  });
});

describe("lo que se rechaza sin preguntar al demonio", () => {
  const casos: [string, () => Promise<{ estado: number }>, number][] = [
    ["un GET", () => consulta(MY_KBS, { metodo: "GET" }), 405],
    ["sin Origin", () => consulta(MY_KBS, { cabeceras: { Origin: null } }), 403],
    ["otro Origin", () => consulta(MY_KBS, { cabeceras: { Origin: "https://otro.example" } }), 403],
    ["sin X-Mae-Web", () => consulta(MY_KBS, { cabeceras: { "X-Mae-Web": null } }), 403],
    [
      "X-Mae-Web distinto de 1",
      () => consulta(MY_KBS, { cabeceras: { "X-Mae-Web": "true" } }),
      403,
    ],
    [
      "Sec-Fetch-Site same-site",
      () => consulta(MY_KBS, { cabeceras: { "Sec-Fetch-Site": "same-site" } }),
      403,
    ],
    [
      "un formulario (text/plain)",
      () => consulta(MY_KBS, { cabeceras: { "Content-Type": "text/plain" } }),
      415,
    ],
    [
      "otro tipo que empieza igual (application/json-x)",
      () => consulta(MY_KBS, { cabeceras: { "Content-Type": "application/json-x" } }),
      415,
    ],
    ["sin cookie", () => consulta(MY_KBS, { cabeceras: { Cookie: null } }), 401],
    ["una sesión que no existe", () => consulta(MY_KBS, { cabeceras: { Cookie: "s=nada" } }), 401],
    ["un método fuera de la lista", () => consulta({ ...MY_KBS, method: "kb/query.get" }), 403],
    ["sin método", () => consulta({ jsonrpc: "2.0", id: 1 }), 403],
    ["un lote (una lista)", () => consulta([MY_KBS]), 400],
    ["un JSON que no es objeto", () => pedir("/_/kb/query", '"kb/query.my_kbs"'), 400],
    ["algo que no es JSON", () => pedir("/_/kb/query", "{method: kb/query.my_kbs}"), 400],
    ["basura tras el objeto", () => pedir("/_/kb/query", `${JSON.stringify(MY_KBS)}x`), 400],
  ];
  for (const [nombre, hacer, estado] of casos)
    it(`${nombre}: ${String(estado)}`, async () => {
      const r = await hacer();
      expect(r.estado).toBe(estado);
      expect(pedidos).toHaveLength(0);
    });

  it("una sesión cuyo token ya no vale: 401", async () => {
    vivas.set("s1", { sub: "persona-1", token: null });
    expect((await consulta()).estado).toBe(401);
    expect(pedidos).toHaveLength(0);
  });

  it("un cuerpo que pasa del tope de su ruta: 413 (64 KiB la consulta, 16 KiB la identidad)", async () => {
    const relleno = (n: number) => JSON.stringify({ ...MY_KBS, params: { x: "a".repeat(n) } });
    const casi = relleno(20 * 1024);
    expect((await pedir("/_/kb/query", casi)).estado).toBe(200);
    expect((await pedir("/_/identity/bind", casi)).estado).toBe(413);
    expect((await pedir("/_/kb/query", relleno(64 * 1024))).estado).toBe(413);
    expect(pedidos.map((p) => p.ruta)).toEqual(["/"]);
  });

  it("una ruta que no es exactamente la suya no la atiende", async () => {
    for (const ruta of ["/_/kb/query?x=1", "/_/kb/query/", "/_/identity/", "/_/kb/get"])
      expect((await pedir(ruta, JSON.stringify(MY_KBS))).estado).toBe(404);
    expect(pedidos).toHaveLength(0);
  });

  it("ningún método fuera de la lista llega al demonio", async () => {
    // Una petición por caso: con FC_VECES, más que el tope por persona (PETICIONES_POR_MINUTO), que
    // contestaría 429 antes de mirar el método. El tope lo prueba su propia prueba (abajo).
    await cerrar(bff);
    await montar(1_000_000);
    await fc.assert(
      fc.asyncProperty(
        fc.oneof(
          fc.string(),
          fc.constantFrom("kb/query.list", "kb/query.search", "kb/join", "session/renew"),
        ),
        async (metodo) => {
          fc.pre(!METODOS_CONSULTA.has(metodo));
          pedidos = [];
          const r = await consulta({ ...MY_KBS, method: metodo });
          return r.estado === 403 && pedidos.length === 0;
        },
      ),
    );
  });
});

describe("las consultas del almacén: kb/query.revisions y kb/query.get de una revisión", () => {
  const GET = {
    jsonrpc: "2.0",
    id: 2,
    method: "kb/query.get",
    params: { kb_id: "k", node_id: "n", revision: "rv-1" },
  };
  it("kb/query.revisions y kb/query.get con revision pasan tal cual", async () => {
    contestar = () => json(200, { jsonrpc: "2.0", id: 2, result: {} });
    const revisiones = {
      ...GET,
      method: "kb/query.revisions",
      params: { kb_id: "k", node_id: "n" },
    };
    expect((await consulta(revisiones)).estado).toBe(200);
    expect((await consulta(GET)).estado).toBe(200);
    expect(pedidos.map((p) => JSON.parse(p.cuerpo) as unknown)).toEqual([revisiones, GET]);
  });

  it("kb/query.get sin revision (el texto vivo del nodo), o con una que no es un texto: 403, sin preguntar al demonio", async () => {
    const sin = { ...GET.params } as Record<string, unknown>;
    delete sin["revision"];
    for (const params of [
      sin,
      { ...GET.params, revision: "" },
      { ...GET.params, revision: 1 },
      { ...GET.params, revision: null },
      { ...GET.params, revision: ["rv-1"] },
      null,
      ["k", "n", "rv-1"],
      "rv-1",
    ]) {
      const r = await consulta({ ...GET, params });
      expect(r.estado, JSON.stringify(params)).toBe(403);
    }
    expect(pedidos).toHaveLength(0);
  });
});

describe("el tope de peticiones por persona", () => {
  it("pasado el tope, 429 para esa persona, y la otra sigue", async () => {
    await cerrar(bff);
    await montar(3);
    for (let i = 0; i < 3; i++) expect((await consulta()).estado).toBe(200);
    expect((await consulta()).estado).toBe(429);
    expect((await consulta(MY_KBS, { cabeceras: { Cookie: "s=s2" } })).estado).toBe(200);
    expect(pedidos).toHaveLength(4);
  });
});

describe("lo que vuelve del demonio", () => {
  it("una negativa suya vuelve con su estado y su cuerpo (kind, field), y sin sus cabeceras", async () => {
    contestar = () =>
      json(
        409,
        { error: { kind: "already_bound", field: "public_key" } },
        {
          "Set-Cookie": "d=1",
          "X-Demonio": "si",
        },
      );
    const r = await pedir("/_/identity/bind", JSON.stringify({ public_key: "k" }));
    expect(r.estado).toBe(409);
    expect(JSON.parse(r.cuerpo)).toEqual({ error: { kind: "already_bound", field: "public_key" } });
    expect(r.cabeceras["set-cookie"]).toBeUndefined();
    expect(r.cabeceras["x-demonio"]).toBeUndefined();
    expect(r.cabeceras["cache-control"]).toBe("private, no-store");
    expect(r.cabeceras["content-type"]).toBe("application/json");
  });

  const malas: [string, () => Contestacion][] = [
    [
      "un cuerpo que no es JSON",
      () => ({ estado: 200, cabeceras: { "Content-Type": "application/json" }, cuerpo: "<html>" }),
    ],
    [
      "JSON con otro Content-Type",
      () => ({ estado: 200, cabeceras: { "Content-Type": "text/html" }, cuerpo: "{}" }),
    ],
    ["una lista", () => json(200, [1])],
    ["una redirección", () => json(302, {}, { Location: "https://otro.example/" })],
    ["más de 256 KiB", () => json(200, { x: "a".repeat(256 * 1024) })],
  ];
  for (const [nombre, c] of malas)
    it(`${nombre}: 502`, async () => {
      contestar = c;
      const r = await consulta();
      expect(r.estado).toBe(502);
      expect(r.cuerpo).toBe("");
    });

  it("un demonio que corta sin contestar: 502", async () => {
    contestar = () => {
      demonio.closeAllConnections();
      return { estado: 0, cabeceras: {}, cuerpo: "" };
    };
    expect((await consulta()).estado).toBe(502);
  });

  it("un demonio que corta a media respuesta: 502, no lo que llegó", async () => {
    contestar = () => ({
      estado: -200,
      cabeceras: { "Content-Type": "application/json" },
      cuerpo: '{"jsonrpc":"2.0"}',
    });
    const r = await consulta();
    expect(r.estado).toBe(502);
    expect(r.cuerpo).toBe("");
  });

  it("un demonio caído: 502", async () => {
    await cerrar(demonio);
    expect((await consulta()).estado).toBe(502);
  });
});

describe("GET /_/yo: quién es la sesión", () => {
  const yo = (cabeceras: Record<string, string | null> = {}) =>
    pedir("/_/yo", "", {
      metodo: "GET",
      cabeceras: { Origin: null, "Content-Type": null, ...cabeceras },
    });

  it("con la sesión de la cookie: el emisor, la audiencia del demonio, el sujeto, el nombre y su token anti-CSRF; sin caché ni recurso de otros", async () => {
    vivas.set("s1", { sub: "persona-1", token: "token-1", nombre: "Persona Uno" });
    const r = await yo();
    expect(r.estado).toBe(200);
    expect(JSON.parse(r.cuerpo)).toEqual({
      iss: "https://idp.example/o/mae-web/",
      aud: "https://demonio.example:9475",
      sub: "persona-1",
      nombre: "Persona Uno",
      csrf: "csrf-de-persona-1",
      // Las KB en las que el editor firma (MAE_WEB_FIRMAR_KBS; ADR-0017).
      firmar: ["kb-firma"],
    });
    expect(r.cabeceras["cache-control"]).toBe("private, no-store");
    expect(r.cabeceras["cross-origin-resource-policy"]).toBe("same-origin");
    expect(r.cabeceras["vary"]).toBe("Cookie");
    expect(JSON.parse((await yo({ Cookie: "s=s2" })).cuerpo)).toMatchObject({ sub: "persona-2" });
    // Con el Origin del editor (si el navegador lo manda), igual.
    expect((await yo({ Origin: ORIGEN })).estado).toBe(200);
    expect(pedidos).toHaveLength(0);
  });

  it.each([
    ["sin X-Mae-Web", { "X-Mae-Web": null }, 403],
    ["desde otro sitio", { "Sec-Fetch-Site": "cross-site" }, 403],
    ["con otro Origin", { Origin: "https://otro.example" }, 403],
    ["sin sesión", { Cookie: null }, 401],
    ["con una sesión que no existe", { Cookie: "s=nada" }, 401],
  ] as const)("%s (%o): %i, sin nada de la sesión", async (_n, cabeceras, estado) => {
    const r = await yo(cabeceras);
    expect(r.estado).toBe(estado);
    expect(r.cuerpo).toBe("");
  });

  it("un POST: 405", async () => {
    expect((await pedir("/_/yo", "{}")).estado).toBe(405);
  });
});
