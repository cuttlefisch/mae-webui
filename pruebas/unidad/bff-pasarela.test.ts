// SPDX-License-Identifier: GPL-3.0-or-later
// Lo que el editor pide al demonio por HTTP a través del servidor (src/servicio/bff/pasarela.ts; ADR-0005,
// enmienda del 2026-11-21), contra un demonio de prueba que apunta lo que le llega: qué se rechaza sin
// preguntarle, qué le llega (el token de la persona, el Origin, el cuerpo vuelto a escribir) y qué vuelve
// al navegador (solo un objeto JSON, con su estado, y nada de sus cabeceras).
import {
  createServer,
  request,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { connect as conectarTcp, type AddressInfo } from "node:net";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FuenteDeSesiones } from "../../src/servicio/bff/guardas.ts";
import {
  MAX_RESPUESTA,
  MAX_RESPUESTA_DOCUMENTO,
  MAX_RESPUESTA_MAPA,
  respuestaPermitida,
  METODOS_CONSULTA,
  crearPasarela,
  lecturaDeConsulta,
  TODAS,
  type Firmar,
} from "../../src/servicio/bff/pasarela.ts";
import { SEARCH_MAX_CHARS } from "../../src/editor/tope-busqueda.ts";
import { leerYo } from "../../src/editor/sesion-servidor.ts";
import type { Evento } from "../../src/servicio/bff/registro.ts";
import type { SesionViva } from "../../src/servicio/sesion/sesiones.ts";
import { POR_PAGINA } from "../../src/editor/publicada.ts";
import { ficherosRevision } from "../comun/datos-revisiones.ts";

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
  /** Si va, la respuesta no sale hasta que se cumpla. */
  espera?: Promise<void>;
}

let pedidos: Pedido[];
let contestar: (p: Pedido) => Contestacion;
let demonio: Server;
let urlDemonio: URL;
let vivas: Map<string, { sub: string; token: string | null; nombre?: string }>;
let bff: Server;
let puertoBff = 0;
/** Si va, sesion.token() no contesta hasta que se cumpla lo que devuelve. */
let alPedirToken: (() => Promise<void>) | null = null;
/** Lo que la pasarela anotó en el registro (registro.ts). */
let anotados: Evento[] = [];
/** El reloj de la pasarela (lo que recuerda de las KB de solo lectura). */
let reloj = 1_000_000;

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
      token: () => (alPedirToken?.() ?? Promise.resolve()).then(() => v.token),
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

async function montar(
  peticionesPorMinuto?: number,
  alta: { contactoAcceso?: string; esperaAltaMin?: number } = {},
  firmar: Firmar = ["kb-firma"],
): Promise<void> {
  const p = crearPasarela({
    demonio: urlDemonio,
    emisor: "https://idp.example/o/mae-web/",
    audiencia: "https://demonio.example:9475",
    origenes: [ORIGEN],
    firmar,
    sesiones,
    idDeSesion: (req) => /(?:^|;\s*)s=([^;]+)/.exec(req.headers.cookie ?? "")?.[1] ?? null,
    ahora: () => reloj,
    registro: {
      anotar: (e) => {
        anotados.push(e);
      },
    },
    ...(peticionesPorMinuto === undefined ? {} : { peticionesPorMinuto }),
    ...alta,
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
  anotados = [];
  alPedirToken = null;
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
      void (c.espera ?? Promise.resolve()).then(() => {
        res.writeHead(c.estado, c.cabeceras).end(c.cuerpo);
      });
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
/** El método JSON-RPC de lo que llegó al demonio. */
const metodoDe = (p: Pedido): unknown => (JSON.parse(p.cuerpo) as { method?: unknown }).method;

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
    for (const [ruta, cuerpo] of [
      ["/identity/challenge", { fingerprint: "SHA256:x" }],
      ["/identity/bind", { challenge_id: "c", public_key: "k", signature: "s" }],
    ] as const) {
      const r = await pedir(`/_${ruta}`, JSON.stringify(cuerpo));
      expect(r.estado).toBe(200);
    }
    expect(pedidos.map((p) => p.ruta)).toEqual(["/identity/challenge", "/identity/bind"]);
    expect(pedidos.every((p) => p.cabeceras.authorization === "Bearer token-1")).toBe(true);
  });

  it("challenge, bind y unbind: solo los campos que lee el demonio, en texto; uno de más o de otro tipo, 400, sin preguntarle", async () => {
    // Los que lee MAE (daemon/src/oauth_binding.rs: issue_challenge, parse_bind, unbind_own) y manda
    // la página de la clave (src/editor/sesion.ts).
    const campos: [string, Record<string, string>][] = [
      ["/_/identity/challenge", { fingerprint: "SHA256:x" }],
      ["/_/identity/bind", { challenge_id: "c", public_key: "k", signature: "s" }],
      ["/_/identity/unbind", { fingerprint: "SHA256:x" }],
    ];
    for (const [ruta, bien] of campos) {
      expect((await pedir(ruta, JSON.stringify({ ...bien, extra: "1" }))).estado, ruta).toBe(400);
      expect((await pedir(ruta, JSON.stringify({ ...bien, kb_id: "k" }))).estado, ruta).toBe(400);
      // Los de otra ruta tampoco: cada una, los suyos.
      const ajenos = ["fingerprint", "challenge_id", "public_key", "signature"].filter(
        (k) => !(k in bien),
      );
      for (const k of ajenos)
        expect(
          (await pedir(ruta, JSON.stringify({ ...bien, [k]: "x" }))).estado,
          `${ruta} ${k}`,
        ).toBe(400);
      for (const k of Object.keys(bien)) {
        expect((await pedir(ruta, JSON.stringify({ ...bien, [k]: { a: 1 } }))).estado, ruta).toBe(
          400,
        );
        expect((await pedir(ruta, JSON.stringify({ ...bien, [k]: 1 }))).estado, ruta).toBe(400);
      }
    }
    expect(pedidos).toHaveLength(0);
    // Los de verdad, y con menos (lo que falte lo dice el demonio): pasan.
    for (const [ruta, bien] of campos) {
      expect((await pedir(ruta, JSON.stringify(bien))).estado, ruta).toBe(200);
      expect((await pedir(ruta, "{}")).estado, ruta).toBe(200);
    }
    expect(pedidos).toHaveLength(6);
  });

  it("/_/identity/unbind: a POST /identity/unbind, con su cuerpo; /_/identity/binding: a GET /identity/binding, sin cuerpo", async () => {
    contestar = () => json(200, { unbound: "SHA256:x" });
    const u = await pedir("/_/identity/unbind", '{"fingerprint":"SHA256:x"}');
    expect(u.estado).toBe(200);
    expect(JSON.parse(u.cuerpo)).toEqual({ unbound: "SHA256:x" });
    contestar = () => json(200, { fingerprint: "SHA256:x" });
    const b = await pedir("/_/identity/binding", "{}");
    expect(b.estado).toBe(200);
    expect(pedidos.map((p) => [p.metodo, p.ruta])).toEqual([
      ["POST", "/identity/unbind"],
      ["GET", "/identity/binding"],
    ]);
    expect(JSON.parse(pedidos[0]?.cuerpo ?? "")).toEqual({ fingerprint: "SHA256:x" });
    expect(pedidos[1]?.cuerpo).toBe("");
    expect(pedidos[1]?.cabeceras["content-type"]).toBeUndefined();
    expect(pedidos.every((p) => p.cabeceras.authorization === "Bearer token-1")).toBe(true);
  });

  it("/_/identity/binding con algo en el cuerpo: 400, sin preguntar al demonio", async () => {
    expect((await pedir("/_/identity/binding", '{"fingerprint":"SHA256:x"}')).estado).toBe(400);
    expect(pedidos).toHaveLength(0);
  });

  it("una negativa de /identity/unbind vuelve tal cual: su kind y su max_age, arriba (no en data)", async () => {
    const negativa = {
      error: "access_denied",
      error_description: "x",
      kind: "reauthentication_required",
      max_age: 120,
    };
    contestar = () => json(403, negativa);
    const r = await pedir("/_/identity/unbind", '{"fingerprint":"SHA256:x"}');
    expect(r.estado).toBe(403);
    expect(JSON.parse(r.cuerpo)).toEqual(negativa);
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
    // El relleno, fuera de params (que mis KB no lleva): el servidor vuelve a escribir el cuerpo sin él.
    const relleno = (n: number) => JSON.stringify({ ...MY_KBS, relleno: "a".repeat(n) });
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

describe("las consultas del almacén: kb/query.get de una revisión", () => {
  const GET = {
    jsonrpc: "2.0",
    id: 2,
    method: "kb/query.get",
    params: { kb_id: "k", node_id: "n", revision: "rv-1" },
  };
  it("kb/query.get con revision pasa tal cual", async () => {
    contestar = () => json(200, { jsonrpc: "2.0", id: 2, result: {} });
    expect((await consulta(GET)).estado).toBe(200);
    expect(pedidos.map((p) => JSON.parse(p.cuerpo) as unknown)).toEqual([GET]);
  });

  it("kb/query.revisions no la pide nadie de la app: 403, sin preguntar al demonio", async () => {
    contestar = () => json(200, { jsonrpc: "2.0", id: 2, result: {} });
    const r = await consulta({
      ...GET,
      method: "kb/query.revisions",
      params: { kb_id: "k", node_id: "n" },
    });
    expect(r.estado).toBe(403);
    expect(pedidos).toHaveLength(0);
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
    // El texto vivo (sin revision) solo pasaría en una KB de solo lectura: se pregunta eso y nada más.
    expect(pedidos.map((p) => metodoDe(p))).toEqual(["kb/query.capabilities"]);
  });
});

describe("cada consulta, solo con los parámetros que manda el editor (MAE pasa por alto los que no conoce)", () => {
  const PUBLICADA = { kb_id: "k", node_id: "n", view: "published" };
  const REVISION = { kb_id: "k", node_id: "n", revision: "rv-1" };
  const LISTA = { kb_id: "k", view: "published", limit: 50 };
  const pide = (method: string, params: unknown) => ({ jsonrpc: "2.0", id: 5, method, params });

  it("las formas del editor pasan: mis KB sin parámetros, la página publicada, una revisión, y la lista con su cursor", async () => {
    contestar = () => json(200, { jsonrpc: "2.0", id: 5, result: { kbs: [] } });
    expect((await consulta({ jsonrpc: "2.0", id: 5, method: "kb/query.my_kbs" })).estado).toBe(200);
    expect((await consulta(pide("kb/query.my_kbs", {}))).estado).toBe(200);
    expect((await consulta(pide("kb/query.get", REVISION))).estado).toBe(200);
    expect((await consulta(pide("kb/query.get", PUBLICADA))).estado).not.toBe(403);
    for (const after of ["0b8c", null])
      expect((await consulta(pide("kb/query.list", { ...LISTA, after }))).estado).not.toBe(403);
    expect(pedidos).toHaveLength(6);
  });

  it("un parámetro de más, o uno de los suyos que falta o no vale: 403, sin preguntar al demonio", async () => {
    const casos: [string, unknown][] = [
      ["kb/query.my_kbs", { kb_id: "k" }],
      ["kb/query.my_kbs", { extra: 1 }],
      ["kb/query.my_kbs", null],
      ["kb/query.my_kbs", []],
      ["kb/query.get", { ...PUBLICADA, extra: 1 }],
      ["kb/query.get", { ...PUBLICADA, depth: 2 }],
      ["kb/query.get", { kb_id: "k", view: "published" }],
      ["kb/query.get", { ...PUBLICADA, kb_id: "" }],
      ["kb/query.get", { ...PUBLICADA, node_id: 7 }],
      ["kb/query.get", { ...REVISION, extra: 1 }],
      ["kb/query.get", { kb_id: "k", revision: "rv-1" }],
      ["kb/query.get", { ...REVISION, kb_id: "" }],
      ["kb/query.get", { node_id: "n", revision: "rv-1" }],
      ["kb/query.list", { ...LISTA, extra: 1 }],
      ["kb/query.list", { ...LISTA, filter: "x" }],
      ["kb/query.list", { ...LISTA, node_id: "n" }],
      ["kb/query.list", { view: "published" }],
      ["kb/query.list", { ...LISTA, limit: 0 }],
      ["kb/query.list", { ...LISTA, limit: 1001 }],
      ["kb/query.list", { ...LISTA, limit: "5" }],
      ["kb/query.list", { ...LISTA, limit: 1.5 }],
      ["kb/query.list", { ...LISTA, after: 1 }],
      ["kb/query.list", { ...LISTA, after: "" }],
    ];
    for (const [metodo, params] of casos) {
      const r = await consulta(pide(metodo, params));
      expect(r.estado, `${metodo} ${JSON.stringify(params)}`).toBe(403);
    }
    // Ninguna llega al demonio: cada una lleva view o revision, que la lectura de trabajo no admite.
    expect(pedidos).toEqual([]);
  });
});

describe("el mapa que MAE deriva: kb/query.floor_model con solo la KB (y su tipo, si va)", () => {
  const MAPA = { jsonrpc: "2.0", id: 3, method: "kb/query.floor_model", params: { kb_id: "k" } };
  /** Un mapa de `bytes` bytes de relleno (lo que cuenta es su tamaño). */
  const mapaDe = (bytes: number) =>
    json(200, {
      jsonrpc: "2.0",
      id: 3,
      result: { schema: "floor_model/1", relleno: "x".repeat(bytes) },
    });
  it("con kb_id, o con kb_id y type: pasa tal cual, y su respuesta vuelve tal cual", async () => {
    contestar = () => json(200, { jsonrpc: "2.0", id: 3, result: { schema: "floor_model/1" } });
    const conTipo = { ...MAPA, params: { kb_id: "k", type: "type:mapa" } };
    const r = await consulta(MAPA);
    expect(r.estado).toBe(200);
    expect(JSON.parse(r.cuerpo)).toEqual({
      jsonrpc: "2.0",
      id: 3,
      result: { schema: "floor_model/1" },
    });
    expect((await consulta(conTipo)).estado).toBe(200);
    expect(pedidos.map((p) => JSON.parse(p.cuerpo) as unknown)).toEqual([MAPA, conTipo]);
  });

  it("otros parámetros, o los suyos sin ser textos: 403, sin preguntar al demonio", async () => {
    for (const params of [
      {},
      { kb_id: 1 },
      { kb_id: null },
      { kb_id: "k", type: 1 },
      { kb_id: "k", type: null },
      { kb_id: "k", view: "published" },
      { kb_id: "k", node_id: "n" },
      { kb_id: "k", limit: 1 },
      JSON.parse('{"kb_id":"k","__proto__":{"node_id":"n"}}') as unknown,
      JSON.parse('{"kb_id":"k","constructor":"x"}') as unknown,
      null,
      ["k"],
      "k",
    ]) {
      const r = await consulta({ ...MAPA, params });
      expect(r.estado, JSON.stringify(params)).toBe(403);
    }
    expect(pedidos).toHaveLength(0);
  });

  it("su tope, MAX_RESPUESTA_MAPA (4 MiB): por debajo vuelve entero; por encima, 502 y nunca a medias", async () => {
    expect(MAX_RESPUESTA_MAPA).toBe(4 * 1024 * 1024);
    contestar = () => mapaDe(MAX_RESPUESTA + 1);
    expect((await consulta(MAPA)).estado).toBe(200);
    contestar = () => mapaDe(MAX_RESPUESTA_MAPA + 1);
    expect((await consulta(MAPA)).estado).toBe(502);
  });
});

describe("la vista publicada: kb/query.get y kb/query.list con view «published», y nada más", () => {
  const MAE = ficherosRevision().get("query_published.json") as {
    examples: { name: string; response: unknown }[];
  };
  const deMae = (nombre: string): unknown => {
    const e = MAE.examples.find((x) => x.name === nombre);
    if (e === undefined) throw new Error(`falta ${nombre}`);
    return e.response;
  };
  const GET_MAE = deMae("get, published");
  const LISTA_MAE = deMae("list, published, first page");
  const GET = {
    jsonrpc: "2.0",
    id: 3,
    method: "kb/query.get",
    params: { kb_id: "k", node_id: "n", view: "published" },
  };
  const LIST = {
    jsonrpc: "2.0",
    id: 4,
    method: "kb/query.list",
    params: { kb_id: "k", view: "published", limit: 50 },
  };
  it("pasan tal cual, y sus respuestas (las de los ejemplos de MAE) vuelven tal cual", async () => {
    contestar = (p) =>
      json(
        200,
        (JSON.parse(p.cuerpo) as { method: string }).method === "kb/query.list"
          ? LISTA_MAE
          : GET_MAE,
      );
    const g = await consulta(GET);
    const l = await consulta(LIST);
    expect([g.estado, l.estado]).toEqual([200, 200]);
    expect(JSON.parse(g.cuerpo)).toEqual(GET_MAE);
    expect(JSON.parse(l.cuerpo)).toEqual(LISTA_MAE);
    expect(pedidos.map((p) => JSON.parse(p.cuerpo) as unknown)).toEqual([GET, LIST]);
  });

  it("una respuesta que no es la vista publicada no vuelve (la copia de trabajo, de una KB sin revisión): 502", async () => {
    const resultado = (GET_MAE as { result: Record<string, unknown> }).result;
    const sinRevision = { ...resultado };
    delete sinRevision["revision"];
    const listaResultado = (LISTA_MAE as { result: Record<string, unknown> }).result;
    const sinView = { ...listaResultado };
    delete sinView["view"];
    const casos: [typeof GET | typeof LIST, unknown][] = [
      // La copia de trabajo de un nodo: su texto, sin revision.
      [GET, sinRevision],
      [GET, { ...resultado, revision: null }],
      [GET, { ...resultado, revision: "rv-01a7c2-1" }],
      // La vista publicada solo sirve la revisión en vigor.
      [
        GET,
        { ...resultado, revision: { ...(resultado["revision"] as object), state: "superseded" } },
      ],
      [GET, { ...resultado, revision: { ...(resultado["revision"] as object), state: undefined } }],
      [GET, null],
      [GET, [resultado]],
      // La lista de trabajo: no dice view.
      [LIST, sinView],
      [LIST, { ...listaResultado, view: "working" }],
      [LIST, "published"],
    ];
    for (const [pedido, result] of casos) {
      contestar = () => json(200, { jsonrpc: "2.0", id: pedido.id, result });
      const r = await consulta(pedido);
      expect(r.estado, `${pedido.method} ${JSON.stringify(result).slice(0, 120)}`).toBe(502);
      expect(r.cuerpo).not.toContain("approved text");
    }
  });

  it("una negativa de MAE (sin result) vuelve tal cual, con su estado y su kind", async () => {
    const SIN = (
      (ficherosRevision().get("query_published.json") as { refusals: { response: unknown }[] })
        .refusals[0] as { response: unknown }
    ).response;
    contestar = () => json(200, SIN);
    const r = await consulta(GET);
    expect(r.estado).toBe(200);
    expect(JSON.parse(r.cuerpo)).toEqual(SIN);
  });

  it("respuestaPermitida no mira lo que no es la vista publicada: my_kbs y una revisión por su id", () => {
    const cualquiera = { jsonrpc: "2.0", id: 1, result: { body: "x" } };
    for (const cuerpo of [
      MY_KBS,
      { method: "kb/query.get", params: { kb_id: "k", node_id: "n", revision: "rv-1" } },
    ])
      expect(respuestaPermitida(cuerpo as Record<string, unknown>, cualquiera)).toBe(true);
  });

  it("la vista de trabajo (sin view, «working» u otra) no pasa: ni el texto vivo ni la lista; 403 sin preguntar al demonio", async () => {
    const sinVista = (o: Record<string, unknown>) => {
      const c = { ...o };
      delete c["view"];
      return c;
    };
    for (const [metodo, base] of [
      ["kb/query.get", GET.params],
      ["kb/query.list", LIST.params],
    ] as const) {
      for (const params of [
        sinVista(base),
        { ...base, view: "working" },
        { ...base, view: "Published" },
        { ...base, view: ["published"] },
        { ...base, view: null },
        null,
        ["published"],
        "published",
      ]) {
        const r = await consulta({ ...GET, method: metodo, params });
        expect(r.estado, `${metodo} ${JSON.stringify(params)}`).toBe(403);
      }
    }
    // Sin view: solo en una KB de solo lectura, y esta no lo es (el demonio de prueba no lo dice). Al
    // demonio llega la pregunta, nunca la lectura.
    expect(pedidos.map((p) => metodoDe(p))).toEqual([
      "kb/query.capabilities",
      "kb/query.capabilities",
    ]);
  });

  it("kb/query.get con revision y view a la vez (sea cual sea la view): 403, sin depender de cuál atienda MAE", async () => {
    for (const view of ["published", "working", null]) {
      const r = await consulta({ ...GET, params: { ...GET.params, view, revision: "rv-1" } });
      expect(r.estado, String(view)).toBe(403);
    }
    expect(pedidos).toHaveLength(0);
  });

  it("kb/query.get con view «published» y una revision que no vale: 403 (la revision manda, y tiene que ser un texto)", async () => {
    for (const revision of ["", 1, null, ["rv-1"]]) {
      const r = await consulta({ ...GET, params: { ...GET.params, revision } });
      expect(r.estado, JSON.stringify(revision)).toBe(403);
    }
    expect(pedidos).toHaveLength(0);
  });
});

describe("la búsqueda: kb/query.search de la vista publicada, o de una KB de solo lectura", () => {
  const F = ficherosRevision().get("query_search_published.json") as {
    examples: { name: string; request: Record<string, unknown>; response: unknown }[];
  };
  const LECTOR = F.examples.find((e) => e.name === "a reader searches the published view");
  if (LECTOR === undefined) throw new Error("falta el ejemplo del lector");
  const SEARCH = {
    jsonrpc: "2.0",
    id: 71,
    method: "kb/query.search",
    params: { kb_id: "k", query: "supplier", view: "published" },
  };

  it("pasa tal cual (también con limit y offset), y la respuesta de MAE vuelve tal cual", async () => {
    contestar = () => json(200, LECTOR.response);
    const otra = { ...SEARCH, params: { ...SEARCH.params, limit: 20, offset: 0 } };
    for (const c of [SEARCH, otra]) {
      const r = await consulta(c);
      expect(r.estado).toBe(200);
      expect(JSON.parse(r.cuerpo)).toEqual(LECTOR.response);
    }
    expect(pedidos.map((p) => JSON.parse(p.cuerpo) as unknown)).toEqual([SEARCH, otra]);
    expect(anotados.map((e) => (e.evento === "lectura" ? e.pagina : null))).toEqual([
      "explorador",
      "explorador",
    ]);
    expect(JSON.stringify(anotados.map((e) => ({ ...e, req: null })))).not.toContain("supplier");
  });

  it("un parámetro de más o que no vale, u otra view: 403, sin preguntar al demonio", async () => {
    const base = SEARCH.params;
    for (const params of [
      { ...base, view: "working" },
      { ...base, view: null },
      { ...base, extra: 1 },
      { ...base, node_id: "n" },
      { ...base, revision: "rv-1" },
      { ...base, kb_id: "" },
      { ...base, kb_id: 1 },
      { ...base, query: "" },
      { ...base, query: ["x"] },
      { ...base, query: "x".repeat(SEARCH_MAX_CHARS + 1) },
      { kb_id: "k", view: "published" },
      { ...base, limit: 0 },
      { ...base, limit: 1001 },
      { ...base, limit: "5" },
      { ...base, offset: -1 },
      { ...base, offset: 1.5 },
      null,
    ]) {
      const r = await consulta({ ...SEARCH, params });
      expect(r.estado, JSON.stringify(params)).toBe(403);
    }
    expect(pedidos).toHaveLength(0);
  });

  it("la copia de trabajo (KB sin revisión) no vuelve como vista publicada: 502", async () => {
    contestar = () => json(200, { jsonrpc: "2.0", id: 71, result: { kb_id: "k", results: [] } });
    expect((await consulta(SEARCH)).estado).toBe(502);
  });

  it("sin view: solo en una KB de solo lectura", async () => {
    const sin = { ...SEARCH, params: { kb_id: "k", query: "supplier" } };
    let soloLectura = false;
    contestar = (p) =>
      metodoDe(p) === "kb/query.capabilities"
        ? json(200, { jsonrpc: "2.0", id: 1, result: { kb_id: "k", read_only: soloLectura } })
        : json(200, { jsonrpc: "2.0", id: 71, result: { results: [] } });
    expect((await consulta(sin)).estado).toBe(403);
    expect(pedidos.map(metodoDe)).toEqual(["kb/query.capabilities"]);
    soloLectura = true;
    pedidos = [];
    expect((await consulta(sin)).estado).toBe(200);
    expect(pedidos.map(metodoDe)).toEqual(["kb/query.capabilities", "kb/query.search"]);
  });

  it("sin view, en una KB de solo lectura: los mismos parámetros cerrados, sin preguntar al demonio", async () => {
    const base = { kb_id: "k", query: "supplier" };
    contestar = (p) =>
      metodoDe(p) === "kb/query.capabilities"
        ? json(200, { jsonrpc: "2.0", id: 1, result: { kb_id: "k", read_only: true } })
        : json(200, { jsonrpc: "2.0", id: 71, result: { results: [] } });
    for (const params of [
      { ...base, extra: 1 },
      { ...base, limit: 1001 },
      { ...base, offset: -1 },
      { ...base, query: "x".repeat(SEARCH_MAX_CHARS + 1) },
    ]) {
      const r = await consulta({ ...SEARCH, params });
      expect(r.estado, JSON.stringify(params)).toBe(403);
    }
    expect(pedidos).toHaveLength(0);
    // El tope justo, sin contar los espacios de los extremos, pasa.
    const justo = { ...base, query: ` ${"x".repeat(SEARCH_MAX_CHARS)} ` };
    expect((await consulta({ ...SEARCH, params: justo })).estado).toBe(200);
  });
});

describe("el tope de la respuesta: un documento entero, hasta MAX_RESPUESTA_DOCUMENTO; lo demás, MAX_RESPUESTA", () => {
  const GET = {
    jsonrpc: "2.0",
    id: 5,
    method: "kb/query.get",
    params: { kb_id: "k", node_id: "n", view: "published" },
  };
  /** Una respuesta JSON-RPC cuyo cuerpo serializado mide `bytes` (± el sobre). */
  const conCuerpo = (bytes: number) =>
    json(200, {
      jsonrpc: "2.0",
      id: 5,
      result: { body: "x".repeat(bytes), body_truncated: false, revision: { state: "in_force" } },
    });

  it("los topes: el de un documento cubre lo más que MAE siembra (1 MiB), escapado, con margen", () => {
    expect(MAX_RESPUESTA).toBe(256 * 1024);
    // seed DEFAULT_MAX_BODY_BYTES de MAE (cf71d804, daemon/src/seed/mod.rs:121).
    expect(MAX_RESPUESTA_DOCUMENTO).toBeGreaterThanOrEqual(2 * 1_048_576);
  });

  it("la página más larga de hoy (más de 256 KiB) vuelve entera, en la vista publicada y por revisión", async () => {
    const bytes = 313_228; // más que el tope de lo demás
    contestar = () => conCuerpo(bytes);
    for (const params of [GET.params, { kb_id: "k", node_id: "n", revision: "rv-1" }]) {
      const r = await consulta({ ...GET, params });
      expect(r.estado).toBe(200);
      const leido = JSON.parse(r.cuerpo) as { result: { body: string } };
      expect(leido.result.body).toHaveLength(bytes);
    }
  });

  it("un documento por encima de su tope no se da a medias: 502", async () => {
    contestar = () => conCuerpo(MAX_RESPUESTA_DOCUMENTO + 1);
    expect((await consulta(GET)).estado).toBe(502);
  });

  it("lo demás sigue con MAX_RESPUESTA: kb/query.my_kbs por encima, 502", async () => {
    contestar = () => conCuerpo(MAX_RESPUESTA + 1);
    expect((await consulta()).estado).toBe(502);
  });

  it("una página de la lista publicada: POR_PAGINA filas de 16 KiB (propiedades y adjuntos) vuelven enteras; por encima del tope, 502", async () => {
    const LISTA = {
      ...GET,
      method: "kb/query.list",
      params: { kb_id: "k", view: "published", limit: POR_PAGINA },
    };
    const pagina = (filas: number, bytes: number) =>
      json(200, {
        jsonrpc: "2.0",
        id: 5,
        result: {
          view: "published",
          next_after: null,
          nodes: Array.from({ length: filas }, (_, i) => ({
            id: `n${String(i)}`,
            properties: { NOTA: "x".repeat(bytes) },
          })),
        },
      });
    const fila = 16 * 1024;
    expect(POR_PAGINA * fila).toBeGreaterThan(MAX_RESPUESTA);
    contestar = () => pagina(POR_PAGINA, fila);
    const r = await consulta(LISTA);
    expect(r.estado).toBe(200);
    expect((JSON.parse(r.cuerpo) as { result: { nodes: unknown[] } }).result.nodes).toHaveLength(
      POR_PAGINA,
    );
    contestar = () => pagina(1, MAX_RESPUESTA_DOCUMENTO);
    expect((await consulta(LISTA)).estado).toBe(502);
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

  it("firmando en todas (MAE_WEB_FIRMAR_KBS=*): sin «firmar», que el editor lee como «en todas»", async () => {
    await cerrar(bff);
    await montar(undefined, {}, TODAS);
    vivas.set("s1", { sub: "persona-1", token: "token-1" });
    const r = await yo();
    expect(r.estado).toBe(200);
    const o = JSON.parse(r.cuerpo) as Record<string, unknown>;
    expect(o).toMatchObject({ sub: "persona-1", csrf: "csrf-de-persona-1" });
    expect("firmar" in o).toBe(false);
    // Y el editor, con ese /_/yo, firma en cualquier KB (sesion-servidor.test.ts, «sin firmar»).
    expect(leerYo(r.cuerpo).firmar).toBeUndefined();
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

  it("con la espera del alta y el buzón del servidor: van, para la página de la clave", async () => {
    await cerrar(bff);
    await montar(undefined, { contactoAcceso: "acceso@empresa.example", esperaAltaMin: 20 });
    expect(JSON.parse((await yo()).cuerpo)).toMatchObject({
      contactoAcceso: "acceso@empresa.example",
      esperaAltaMin: 20,
    });
    // Sin sesión, nada.
    expect((await yo({ Cookie: null })).cuerpo).toBe("");
  });
});

describe("la copia de trabajo, solo en una KB de solo lectura (el espejo de la publicación)", () => {
  const KB = "kb-pub";
  const GET_T = {
    jsonrpc: "2.0",
    id: 7,
    method: "kb/query.get",
    params: { kb_id: KB, node_id: "n" },
  };
  const LIST_T = {
    jsonrpc: "2.0",
    id: 8,
    method: "kb/query.list",
    params: { kb_id: KB, limit: 100, after: "x" },
  };
  const CAPACIDADES = {
    jsonrpc: "2.0",
    id: 1,
    method: "kb/query.capabilities",
    params: { kb_id: KB },
  };
  /** El demonio: capabilities dice `soloLectura` (o lo que se le dé); lo demás, un resultado. */
  const demonioCon = (resultado: unknown, estado = 200) => {
    contestar = (p) =>
      metodoDe(p) === "kb/query.capabilities"
        ? json(estado, { jsonrpc: "2.0", id: 1, result: resultado })
        : json(200, { jsonrpc: "2.0", id: 7, result: { node_id: "n", body: "* hola" } });
  };
  const SI = { kb_id: KB, encryption: "none", searchable: true, floor_map: false, read_only: true };

  it("con read_only: true, kb/query.get y kb/query.list de trabajo pasan tal cual, con el token de quien lee", async () => {
    demonioCon(SI);
    for (const c of [GET_T, LIST_T]) {
      pedidos = [];
      reloj += 60_000; // lo recordado ya no vale: se pregunta otra vez
      const r = await consulta(c);
      expect(r.estado, c.method).toBe(200);
      expect(pedidos.map((p) => metodoDe(p))).toEqual(["kb/query.capabilities", c.method]);
      expect(JSON.parse(pedidos[0]?.cuerpo ?? "")).toEqual(CAPACIDADES);
      expect(JSON.parse(pedidos[1]?.cuerpo ?? "")).toEqual(c);
      for (const p of pedidos) expect(p.cabeceras.authorization).toBe("Bearer token-1");
    }
  });

  it("si no lo dice exactamente (false, sin el campo, de otra KB, un texto, una negativa): 403; si contesta mal (sin result, un 5xx, sin JSON): 502; la lectura nunca llega", async () => {
    // 403: el demonio dijo que no, o se negó (es de la KB o de quien lee: «denegado»). 502: no contestó
    // bien (no es de la persona: «error» en el registro, no «denegado»).
    const malos: [unknown, number, number][] = [
      [{ ...SI, read_only: false }, 200, 403],
      [{ kb_id: KB, encryption: "none" }, 200, 403],
      [{ ...SI, kb_id: "otra" }, 200, 403],
      [{ ...SI, read_only: "true" }, 200, 403],
      [{ ...SI, read_only: 1 }, 200, 403],
      [null, 200, 502],
      [SI, 500, 502],
      [SI, 403, 403],
    ];
    for (const [resultado, estado, esperado] of malos) {
      demonioCon(resultado, estado);
      pedidos = [];
      const r = await consulta(GET_T);
      expect(r.estado, JSON.stringify([resultado, estado])).toBe(esperado);
      expect(pedidos.map((p) => metodoDe(p))).toEqual(["kb/query.capabilities"]);
    }
    // Una negativa de MAE (error, sin result): 403; un cuerpo que no es JSON: 502.
    for (const [c, esperado] of [
      [
        json(200, {
          jsonrpc: "2.0",
          id: 1,
          error: { code: -32000, message: "no", data: { kind: "forbidden" } },
        }),
        403,
      ],
      [{ estado: 200, cabeceras: { "Content-Type": "application/json" }, cuerpo: "{no" }, 502],
    ] as const) {
      contestar = (p) => (metodoDe(p) === "kb/query.capabilities" ? c : json(200, { result: {} }));
      pedidos = [];
      expect((await consulta(GET_T)).estado).toBe(esperado);
      expect(pedidos).toHaveLength(1);
    }
  });

  it("una respuesta a la pregunta de más de 16 KiB no vale, aunque diga que sí: 502", async () => {
    demonioCon({ ...SI, relleno: "x".repeat(17 * 1024) });
    reloj += 60_000;
    pedidos = [];
    expect((await consulta(GET_T)).estado).toBe(502);
    expect(pedidos).toHaveLength(1);
    demonioCon({ ...SI, relleno: "x".repeat(15 * 1024) });
    expect((await consulta(GET_T)).estado).toBe(200);
  });

  it("si el demonio no contesta a la pregunta, o se corta: 502, nunca la lectura", async () => {
    for (const estado of [-200]) {
      contestar = (p) =>
        metodoDe(p) === "kb/query.capabilities"
          ? { estado, cabeceras: { "Content-Type": "application/json" }, cuerpo: '{"result":' }
          : json(200, { result: {} });
      pedidos = [];
      expect((await consulta(GET_T)).estado).toBe(502);
      expect(pedidos).toHaveLength(1);
    }
  });

  it("el sí se recuerda SOLO_LECTURA_MS (10 s); el no, nunca", async () => {
    demonioCon(SI);
    reloj += 60_000;
    pedidos = [];
    expect((await consulta(GET_T)).estado).toBe(200);
    reloj += 9_999;
    expect((await consulta(GET_T)).estado).toBe(200);
    expect(pedidos.map((p) => metodoDe(p))).toEqual([
      "kb/query.capabilities",
      "kb/query.get",
      "kb/query.get",
    ]);
    reloj += 1;
    pedidos = [];
    expect((await consulta(GET_T)).estado).toBe(200);
    expect(pedidos.map((p) => metodoDe(p))).toEqual(["kb/query.capabilities", "kb/query.get"]);
    // Pasa a escribible: al acabarse lo recordado, se pregunta y ya no.
    demonioCon({ ...SI, read_only: false });
    reloj += 10_000;
    pedidos = [];
    expect((await consulta(GET_T)).estado).toBe(403);
    expect((await consulta(GET_T)).estado).toBe(403);
    expect(pedidos.map((p) => metodoDe(p))).toEqual([
      "kb/query.capabilities",
      "kb/query.capabilities",
    ]);
  });

  it("lo recordado es de la KB, no de quien preguntó: la lectura de otra persona va con SU token, y decide el demonio", async () => {
    demonioCon(SI);
    reloj += 60_000;
    expect((await consulta(GET_T)).estado).toBe(200);
    pedidos = [];
    const r = await consulta(GET_T, { cabeceras: { Cookie: "s=s2" } });
    expect(r.estado).toBe(200);
    expect(pedidos.map((p) => [metodoDe(p), p.cabeceras.authorization])).toEqual([
      ["kb/query.get", "Bearer token-2"],
    ]);
  });

  it("solo la forma exacta: otros parámetros, view o revision, tipos que no son, límites fuera: 403 sin preguntar", async () => {
    demonioCon(SI);
    const malos: unknown[] = [
      { ...GET_T, params: { kb_id: KB } },
      { ...GET_T, params: { kb_id: KB, node_id: "" } },
      { ...GET_T, params: { kb_id: "", node_id: "n" } },
      { ...GET_T, params: { kb_id: KB, node_id: 1 } },
      { ...GET_T, params: { kb_id: KB, node_id: "n", view: "working" } },
      { ...GET_T, params: { kb_id: KB, node_id: "n", include: "all" } },
      { ...LIST_T, params: { kb_id: KB, limit: 0 } },
      { ...LIST_T, params: { kb_id: KB, limit: 1001 } },
      { ...LIST_T, params: { kb_id: KB, limit: 1.5 } },
      { ...LIST_T, params: { kb_id: KB, after: 3 } },
      { ...LIST_T, params: { kb_id: KB, view: "working" } },
      { ...LIST_T, params: { kb_id: KB, tag: "x" } },
      { ...LIST_T, params: { limit: 10 } },
    ];
    pedidos = [];
    for (const c of malos) expect((await consulta(c)).estado, JSON.stringify(c)).toBe(403);
    expect(pedidos).toHaveLength(0);
  });

  const GRAFO = {
    jsonrpc: "2.0",
    id: 9,
    method: "kb/query.graph",
    params: { kb_id: KB, reading: "all" },
  };

  it("kb/query.graph, con kb_id (y reading), pasa tal cual en una KB de solo lectura; una respuesta grande, entera", async () => {
    const edges = "x".repeat(MAX_RESPUESTA + 1000);
    contestar = (p) =>
      metodoDe(p) === "kb/query.capabilities"
        ? json(200, { jsonrpc: "2.0", id: 1, result: SI })
        : json(200, { jsonrpc: "2.0", id: 9, result: { edges } });
    for (const params of [
      { kb_id: KB },
      { kb_id: KB, reading: "all" },
      { kb_id: KB, reading: "declared" },
    ]) {
      reloj += 60_000;
      pedidos = [];
      const r = await consulta({ ...GRAFO, params });
      expect(r.estado, JSON.stringify(params)).toBe(200);
      expect(r.cuerpo.length).toBeGreaterThan(MAX_RESPUESTA);
      expect(pedidos.map((p) => metodoDe(p))).toEqual(["kb/query.capabilities", "kb/query.graph"]);
      expect(JSON.parse(pedidos[1]?.cuerpo ?? "")).toEqual({ ...GRAFO, params });
    }
  });

  it("kb/query.graph con view u otra forma: 403 sin llamar al demonio", async () => {
    demonioCon(SI);
    reloj += 60_000;
    pedidos = [];
    for (const params of [
      { kb_id: KB, view: "published" },
      { kb_id: KB, view: "working" },
      { kb_id: KB, view: null },
      { kb_id: KB, reading: "todo" },
      { kb_id: KB, reading: null },
      { kb_id: KB, reading: ["all"] },
      { kb_id: KB, limit: 10 },
      { kb_id: "" },
      { kb_id: 1 },
      {},
      null,
    ])
      expect((await consulta({ ...GRAFO, params })).estado, JSON.stringify(params)).toBe(403);
    expect(pedidos).toHaveLength(0);
  });

  it("kb/query.graph de una KB que se escribe: 403, y solo se pregunta si es de solo lectura", async () => {
    demonioCon({ ...SI, read_only: false });
    reloj += 60_000;
    pedidos = [];
    expect((await consulta(GRAFO)).estado).toBe(403);
    expect(pedidos.map((p) => metodoDe(p))).toEqual(["kb/query.capabilities"]);
  });

  it("kb/query.links, neighborhood y titles no van por aquí, ni de solo lectura", async () => {
    demonioCon(SI);
    pedidos = [];
    for (const method of ["kb/query.links", "kb/query.neighborhood", "kb/query.titles"])
      expect((await consulta({ ...GRAFO, method, params: { kb_id: KB } })).estado, method).toBe(
        403,
      );
    expect(pedidos).toHaveLength(0);
  });

  it("kb/query.capabilities, solo con kb_id, pasa tal cual", async () => {
    demonioCon(SI);
    pedidos = [];
    const r = await consulta(CAPACIDADES);
    expect(r.estado).toBe(200);
    expect(JSON.parse(r.cuerpo)).toEqual({ jsonrpc: "2.0", id: 1, result: SI });
    for (const params of [{}, { kb_id: KB, x: 1 }, { kb_id: 1 }, { kb_id: "" }, null])
      expect((await consulta({ ...CAPACIDADES, params })).estado, JSON.stringify(params)).toBe(403);
    expect(pedidos).toHaveLength(1);
  });

  it("la lectura de trabajo vuelve entera hasta MAX_RESPUESTA_DOCUMENTO (una página larga), no MAX_RESPUESTA", async () => {
    const cuerpo = "x".repeat(MAX_RESPUESTA + 1000);
    contestar = (p) =>
      metodoDe(p) === "kb/query.capabilities"
        ? json(200, { jsonrpc: "2.0", id: 1, result: SI })
        : json(200, { jsonrpc: "2.0", id: 7, result: { node_id: "n", body: cuerpo } });
    reloj += 60_000;
    const r = await consulta(GET_T);
    expect(r.estado).toBe(200);
    expect(r.cuerpo.length).toBeGreaterThan(MAX_RESPUESTA);
    expect(r.cuerpo.length).toBeLessThan(MAX_RESPUESTA_DOCUMENTO);
  });
});

describe("las lecturas de contenido por /_/kb/query van al registro", () => {
  const get = (params: Record<string, unknown>) => ({
    jsonrpc: "2.0",
    id: 1,
    method: "kb/query.get",
    params,
  });
  const lecturas = () => anotados.filter((e) => e.evento === "lectura");
  /** Espera a que la respuesta se cierre (el registro se anota al cerrarse). */
  const cerrada = () => new Promise((r) => setTimeout(r, 20));

  it("qué es una lectura: get (nodo, con su id si tiene forma) y list (explorador); lo demás no", () => {
    expect(lecturaDeConsulta(get({ kb_id: "k", node_id: "n-1", view: "published" }))).toEqual({
      kb: "k",
      objeto: "n-1",
      pagina: "nodo",
    });
    expect(lecturaDeConsulta(get({ kb_id: "k", revision: "r1" }))).toEqual({
      kb: "k",
      objeto: null,
      pagina: "nodo",
    });
    expect(
      lecturaDeConsulta({ method: "kb/query.list", params: { kb_id: "k", view: "published" } }),
    ).toEqual({ kb: "k", objeto: null, pagina: "explorador" });
    // Un id que no tiene forma de identificador (texto de quien pide) no va a la línea.
    expect(
      lecturaDeConsulta(get({ kb_id: "k", node_id: "una frase cualquiera" }))?.objeto,
    ).toBeNull();
    for (const c of [
      MY_KBS,
      { method: "kb/query.capabilities", params: { kb_id: "k" } },
      { method: "kb/query.floor_model", params: { kb_id: "k" } },
      get({ kb_id: "../x", node_id: "n" }),
      get({ node_id: "n" }),
      { method: "kb/query.get" },
    ])
      expect(lecturaDeConsulta(c), JSON.stringify(c)).toBeNull();
  });

  it("una lectura que el demonio contesta (los ejemplos de MAE): quién, la KB, el id y «ok»; el índice, también", async () => {
    const MAE = ficherosRevision().get("query_published.json") as {
      examples: { name: string; response: unknown }[];
    };
    const deMae = (n: string) => MAE.examples.find((x) => x.name === n)?.response;
    contestar = (p) =>
      json(
        200,
        (JSON.parse(p.cuerpo) as { method: string }).method === "kb/query.list"
          ? deMae("list, published, first page")
          : deMae("get, published"),
      );
    const g = await consulta(get({ kb_id: "k", node_id: "n", view: "published" }));
    const l = await consulta({
      jsonrpc: "2.0",
      id: 4,
      method: "kb/query.list",
      params: { kb_id: "k", view: "published", limit: 50 },
    });
    expect([g.estado, l.estado]).toEqual([200, 200]);
    await cerrada();
    expect(lecturas()).toMatchObject([
      { evento: "lectura", kb: "k", objeto: "n", pagina: "nodo", resultado: "ok", estado: 200 },
      { evento: "lectura", kb: "k", objeto: null, pagina: "explorador", resultado: "ok" },
    ]);
    expect(lecturas()[0]?.quien?.sub).toBe("persona-1");
  });

  it("una respuesta que la pasarela no deja volver (502): «error»", async () => {
    contestar = () => json(200, { jsonrpc: "2.0", id: 1, result: {} });
    await consulta(get({ kb_id: "k", node_id: "n-1", view: "published" }));
    await cerrada();
    expect(lecturas()).toMatchObject([{ kb: "k", objeto: "n-1", resultado: "error", estado: 502 }]);
  });

  it("una que el demonio niega (not_member): «denegado», con la KB y el id", async () => {
    contestar = () =>
      json(200, {
        jsonrpc: "2.0",
        id: 1,
        error: { code: -32603, message: "no", data: { kind: "not_member" } },
      });
    await consulta(get({ kb_id: "k", node_id: "n-1", view: "published" }));
    await cerrada();
    expect(lecturas()).toMatchObject([
      { kb: "k", objeto: "n-1", pagina: "nodo", resultado: "denegado" },
    ]);
  });

  it("la copia de trabajo de una KB de solo lectura, a quien el demonio no deja leerla: 403, «denegado», y nada más llega al demonio", async () => {
    // Con sesión pero sin permiso en el demonio para esa KB. La
    // pasarela pregunta capabilities con el token de la persona, y el demonio lo niega.
    contestar = () =>
      json(200, {
        jsonrpc: "2.0",
        id: 1,
        error: { code: -32603, message: "no", data: { kind: "not_member" } },
      });
    const r = await consulta(get({ kb_id: "k", node_id: "n-1" }));
    expect(r.estado).toBe(403);
    expect(pedidos.map(metodoDe)).toEqual(["kb/query.capabilities"]);
    expect(pedidos[0]?.cabeceras.authorization).toBe("Bearer token-1");
    await cerrada();
    expect(lecturas()).toMatchObject([
      { kb: "k", objeto: "n-1", pagina: "nodo", resultado: "denegado", estado: 403 },
    ]);
    // El control: la misma lectura, a quien el demonio sí deja (una KB de solo lectura que
    // puede leer), pasa y se anota «ok». Sin él, una pasarela que lo negara todo pasaría lo de arriba.
    contestar = (p) =>
      metodoDe(p) === "kb/query.capabilities"
        ? json(200, {
            jsonrpc: "2.0",
            id: 1,
            result: {
              kb_id: "k",
              encryption: "none",
              searchable: true,
              floor_map: false,
              read_only: true,
            },
          })
        : json(200, { jsonrpc: "2.0", id: 1, result: { node_id: "n-1", body: "* hola" } });
    reloj += 60_000;
    pedidos = [];
    const bien = await consulta(get({ kb_id: "k", node_id: "n-1" }));
    expect(bien.estado).toBe(200);
    expect(pedidos.map(metodoDe)).toEqual(["kb/query.capabilities", "kb/query.get"]);
    await cerrada();
    expect(lecturas().at(-1)).toMatchObject({
      kb: "k",
      objeto: "n-1",
      resultado: "ok",
      estado: 200,
    });
  });

  it("mis KB o las capacidades no son lecturas de contenido: ninguna línea", async () => {
    await consulta(MY_KBS);
    await consulta({
      jsonrpc: "2.0",
      id: 1,
      method: "kb/query.capabilities",
      params: { kb_id: "k" },
    });
    await cerrada();
    expect(lecturas()).toEqual([]);
    // El control: en el mismo montaje, una lectura de contenido sí deja su línea.
    contestar = () =>
      json(200, {
        jsonrpc: "2.0",
        id: 1,
        error: { code: -32603, message: "no", data: { kind: "not_member" } },
      });
    await consulta(get({ kb_id: "k", node_id: "n-1", view: "published" }));
    await cerrada();
    expect(lecturas()).toHaveLength(1);
  });
});

describe("el navegador que se va antes de que se pregunte al demonio: no se le pregunta", () => {
  const get = (params: Record<string, unknown>) => ({
    jsonrpc: "2.0",
    id: 1,
    method: "kb/query.get",
    params,
  });
  /** La línea de una petición abandonada: nada mandado y nada pasado al demonio. */
  const ABANDONADA = { resultado: "error", estado: null, demonio: null };
  const trabajo = get({ kb_id: "k", node_id: "n-1" });
  type Caso = {
    nombre: string;
    ruta: string;
    cuerpo: unknown;
    /** Dónde está la pasarela cuando el navegador se va. */
    durante: "token" | "soloLectura";
    evento: "vinculacion" | "desvinculacion" | "lectura" | null;
  };
  const caso = (
    nombre: string,
    ruta: string,
    cuerpo: unknown,
    evento: Caso["evento"],
    durante: Caso["durante"] = "token",
  ): Caso => ({ nombre, ruta, cuerpo, evento, durante });
  const publicada = get({ kb_id: "k", node_id: "n-1", view: "published" });
  const casos: Caso[] = [
    caso("challenge", "/_/identity/challenge", {}, null),
    caso("bind", "/_/identity/bind", {}, "vinculacion"),
    caso("unbind", "/_/identity/unbind", {}, "desvinculacion"),
    caso("binding", "/_/identity/binding", {}, null),
    caso("my_kbs", "/_/kb/query", MY_KBS, null),
    caso("la vista publicada", "/_/kb/query", publicada, "lectura"),
    caso("la copia de trabajo", "/_/kb/query", trabajo, "lectura"),
    caso("la copia de trabajo", "/_/kb/query", trabajo, "lectura", "soloLectura"),
  ];

  it.each(casos)("$nombre (durante $durante)", async ({ ruta, cuerpo, durante, evento }) => {
    let soltar = (): void => undefined;
    const retenida = new Promise<void>((ok) => {
      soltar = ok;
    });
    let llego = (): void => undefined;
    const enEspera = new Promise<void>((ok) => {
      llego = ok;
    });
    const capacidades = json(200, {
      jsonrpc: "2.0",
      id: 1,
      result: { kb_id: "k", read_only: true },
    });
    if (durante === "token")
      alPedirToken = () => {
        llego();
        return retenida;
      };
    else
      contestar = () => {
        llego();
        return { ...capacidades, espera: retenida };
      };
    const cerradaEnElServidor = new Promise<void>((ok) => {
      bff.once("request", (_, res: ServerResponse) => res.once("close", ok));
    });
    const q = request({
      host: "127.0.0.1",
      port: puertoBff,
      path: ruta,
      method: "POST",
      headers: {
        Origin: ORIGEN,
        Cookie: "s=s1",
        "X-Mae-Web": "1",
        "Content-Type": "application/json",
      },
    });
    q.on("error", () => undefined);
    q.end(JSON.stringify(cuerpo));
    await enEspera;
    q.destroy();
    await cerradaEnElServidor;
    alPedirToken = null;
    soltar();
    // El control: otra petición, entera, después: esa sí llega, y para entonces habría
    // llegado la abandonada.
    contestar = () => json(200, { jsonrpc: "2.0", id: 1, result: { kbs: [] } });
    expect((await consulta(MY_KBS, { cabeceras: { Cookie: "s=s2" } })).estado).toBe(200);
    expect(
      pedidos.map((p) => [p.cabeceras.authorization, p.ruta === "/" ? metodoDe(p) : p.ruta]),
    ).toEqual([
      ...(durante === "soloLectura" ? [["Bearer token-1", "kb/query.capabilities"]] : []),
      ["Bearer token-2", "kb/query.my_kbs"],
    ]);
    expect(anotados).toHaveLength(evento === null ? 0 : 1);
    if (evento !== null) expect(anotados[0]).toMatchObject({ evento, ...ABANDONADA });
  });

  // Dos peticiones en la misma conexión (HTTP/1.1 en tubería): al cortarla, Node solo cierra la respuesta
  // que tiene el socket; la segunda nunca emite «close» y res.closed sigue en false (medido en Node
  // 22.22). Sin mirar el socket de la petición, su acto saldría al demonio y no quedaría ninguna línea.
  it("dos actos en tubería y la conexión se corta: ninguno llega al demonio", async () => {
    let soltar = (): void => undefined;
    const retenida = new Promise<void>((ok) => {
      soltar = ok;
    });
    let tokens = 0;
    let dos = (): void => undefined;
    const ambas = new Promise<void>((ok) => {
      dos = ok;
    });
    alPedirToken = () => {
      tokens++;
      if (tokens === 2) dos();
      return retenida;
    };
    const peticion = (ruta: string) =>
      `POST ${ruta} HTTP/1.1\r\nHost: 127.0.0.1\r\nOrigin: ${ORIGEN}\r\nCookie: s=s1\r\n` +
      `X-Mae-Web: 1\r\nContent-Type: application/json\r\nContent-Length: 2\r\n\r\n{}`;
    // El cierre que cuenta es el del socket del servidor: se espera a él antes de soltar el token.
    const cerradoEnElServidor = new Promise<void>((ok) => {
      bff.once("connection", (s: { once: (e: string, f: () => void) => void }) => {
        s.once("close", () => {
          ok();
        });
      });
    });
    const sock = conectarTcp(puertoBff, "127.0.0.1");
    sock.on("error", () => undefined);
    await new Promise<void>((ok) => {
      sock.once("connect", () => {
        ok();
      });
    });
    sock.write(peticion("/_/identity/unbind") + peticion("/_/identity/unbind"));
    await ambas;
    sock.destroy();
    await cerradoEnElServidor;
    alPedirToken = null;
    soltar();
    contestar = () => json(200, { jsonrpc: "2.0", id: 1, result: { kbs: [] } });
    expect((await consulta(MY_KBS, { cabeceras: { Cookie: "s=s2" } })).estado).toBe(200);
    expect(pedidos.map((p) => (p.ruta === "/" ? metodoDe(p) : p.ruta))).toEqual([
      "kb/query.my_kbs",
    ]);
  });
});

// La línea de un acto de identidad que llegó al demonio se escribe porque llegó, por donde acabe:
// dos desvinculaciones en tubería, ya en el demonio, y la
// conexión cortada antes de que conteste.
describe("la línea de lo que llegó al demonio, aunque el navegador se vaya", () => {
  const hasta = (f: () => boolean) =>
    new Promise<void>((ok) => {
      const mirar = () => {
        if (f()) ok();
        else setImmediate(mirar);
      };
      mirar();
    });

  it("dos desvinculaciones en tubería, ya en el demonio, y la conexión cortada: dos líneas, con lo que contestó", async () => {
    let soltar = (): void => undefined;
    const espera = new Promise<void>((ok) => {
      soltar = ok;
    });
    contestar = () => ({ ...json(200, { ok: true }), espera });
    const peticion =
      `POST /_/identity/unbind HTTP/1.1\r\nHost: 127.0.0.1\r\nOrigin: ${ORIGEN}\r\nCookie: s=s1\r\n` +
      `X-Mae-Web: 1\r\nContent-Type: application/json\r\nContent-Length: 2\r\n\r\n{}`;
    const cerradoEnElServidor = new Promise<void>((ok) => {
      bff.once("connection", (s: { once: (e: string, f: () => void) => void }) => {
        s.once("close", () => {
          ok();
        });
      });
    });
    const sock = conectarTcp(puertoBff, "127.0.0.1");
    sock.on("error", () => undefined);
    await new Promise<void>((ok) => {
      sock.once("connect", () => {
        ok();
      });
    });
    sock.write(peticion + peticion);
    await hasta(() => pedidos.filter((p) => p.ruta === "/identity/unbind").length === 2);
    sock.destroy();
    await cerradoEnElServidor;
    soltar();
    const lineas = () => anotados.filter((e) => e.evento === "desvinculacion");
    await hasta(() => lineas().length === 2);
    expect(
      lineas().map((e) => [
        e.resultado,
        e.estado,
        e.demonio?.contesto === true ? "contesto" : "no",
      ]),
    ).toEqual([
      ["ok", null, "contesto"],
      ["ok", null, "contesto"],
    ]);
  });
});

describe("un fallo interno", () => {
  it("502, y al registro de estado su clase, sin el mensaje", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      alPedirToken = () => Promise.reject(new TypeError("texto-reservado"));
      expect((await consulta()).estado).toBe(502);
      expect(error.mock.calls).toEqual([["servidor: pasarela: TypeError"]]);
    } finally {
      error.mockRestore();
    }
  });
});
