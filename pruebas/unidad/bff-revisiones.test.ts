// SPDX-License-Identifier: GPL-3.0-or-later
// La revisión de documentos a través del servidor
// (src/servicio/bff/pasarela-revisiones.ts), contra un demonio de prueba que contesta con los
// ejemplos de MAE (pruebas/datos/revisiones/) y apunta lo que le llega: qué se rechaza sin
// preguntarle (la lista de métodos, las guardas, los topes, Content-Digest), qué le llega (el token
// de la persona, el cuerpo vuelto a escribir, los bytes del PDF), qué vuelve al navegador (solo un
// objeto JSON, con su estado; sus negativas sin tocar) y qué va al registro de actividad (cada
// acto, con su resultado; nunca texto libre).
import { createHash } from "node:crypto";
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
  METODOS_REVISION,
  crearRevisiones,
  downloadKind,
  resultadoDeTipo,
} from "../../src/servicio/bff/pasarela-revisiones.ts";
import { crearRegistro, huellaSesion } from "../../src/servicio/bff/registro.ts";
import type { SesionViva } from "../../src/servicio/sesion/sesiones.ts";
import { ejemplosRpc, ficherosRevision, type Ejemplo } from "../comun/datos-revisiones.ts";
import { PARAMS_REVISION, paramsRevisionValen } from "../../src/comun/parametros-revision.ts";

type Obj = Record<string, unknown>;

const ORIGEN = "https://editor.example";
const KB = "0b8c5d0e-3f4a-4c61-9d2e-5a7b8c9d0e1f";
const EMISOR = "https://idp.example/o/mae-web/";

const EJEMPLOS = ejemplosRpc();
/**
 * Los ejemplos de MAE de los métodos que pasan, con los parámetros que manda el editor
 * (src/comun/parametros-revision.ts). Los demás de esos métodos (FUERA): campos que la app no cambia.
 */
const NUESTROS = EJEMPLOS.filter(
  (e) =>
    METODOS_REVISION.has(e.method) && paramsRevisionValen(e.method, e.request["params"] as Obj),
);
const FUERA = EJEMPLOS.filter(
  (e) =>
    METODOS_REVISION.has(e.method) && !paramsRevisionValen(e.method, e.request["params"] as Obj),
);
const LECTURAS = new Set([
  "kb/review.status",
  "kb/review.pending",
  "kb/review.in_force",
  "kb/review.events",
  // La política: cualquier miembro la lee y no es un acto (antes, set_policy con solo kb_id, que sí).
  "kb/review.policy",
  // Lo que espera a quien pregunta, en todas sus KB: sin kb_id.
  "kb/review.my_pending",
]);
const BLOB = ficherosRevision().get("blob_upload.json") as Obj;
const BLOB_PETICION = BLOB["request"] as { headers: Record<string, string>; body_utf8: string };
const BLOB_RESPUESTA = BLOB["response"] as { status: number; body: Obj };
const PDF = Buffer.from(BLOB_PETICION.body_utf8, "utf8");
const DIGEST = BLOB_PETICION.headers["Content-Digest"] ?? "";
/** Los topes, como los dice docs/despliegue.org (no los de la constante: un cambio suyo se ve aquí). */
const MAX_REVISION = 64 * 1024;
const MAX_PDF = 10 * 1024 * 1024;
const digestDe = (b: Buffer) => `sha-256=:${createHash("sha256").update(b).digest("base64")}:`;

interface Pedido {
  metodo: string;
  ruta: string;
  cabeceras: IncomingMessage["headers"];
  cuerpo: Buffer;
  /** Si llegó entero (su «end»). */
  completo: boolean;
  /** Se cumple al cerrarse (entero o cortado). */
  cerrado: Promise<void>;
}
interface Contestacion {
  estado: number;
  cabeceras: Record<string, string>;
  cuerpo: string;
  /** Manda las cabeceras y el cuerpo, y se queda ahí: la respuesta no acaba. */
  sinFin?: boolean;
}

let pedidos: Pedido[];
let contestar: (p: Pedido) => Contestacion;
let demonio: Server;
let urlDemonio: URL;
let vivas: Map<string, { sub: string; token: string | null; usuario?: string }>;
/** Si va, sesion.token() falla con esto. */
let falloToken: Error | null = null;
/** Con una promesa, cada token espera a que se cumpla; `alPedirToken`, cada vez que se pide uno. */
let esperaToken: Promise<void> | null = null;
let alPedirToken: (() => void) | null = null;
let bff: Server;
let puertoBff = 0;
let lineas: Obj[];
let esperando: { n: number; ok: () => void }[];

/** Lo que se pidió a las sesiones: si cada mirada contaba como actividad. */
const actividades: boolean[] = [];

const sesiones: FuenteDeSesiones = {
  de(id: string | null, op?: { actividad?: boolean }): SesionViva | null {
    actividades.push(op?.actividad ?? true);
    const v = id === null ? undefined : vivas.get(id);
    if (v === undefined) return null;
    return {
      quien: { sub: v.sub, grupos: [], ...(v.usuario === undefined ? {} : { usuario: v.usuario }) },
      csrf: `csrf-de-${v.sub}`,
      token: () => {
        alPedirToken?.();
        return (esperaToken ?? Promise.resolve()).then(() =>
          falloToken === null ? v.token : Promise.reject(falloToken),
        );
      },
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

/** Cuando el registro tenga `n` líneas (las escribe al cerrarse cada respuesta). */
function hastaLineas(n: number): Promise<void> {
  if (lineas.length >= n) return Promise.resolve();
  return new Promise((ok) => esperando.push({ n, ok }));
}

async function montar(
  peticionesPorMinuto?: number,
  plazoSubidaMs?: number,
  maxDescarga?: number,
  plazoDescargaMs?: number,
): Promise<void> {
  const registro = crearRegistro({
    version: "v",
    proxies: 0,
    emisor: EMISOR,
    escribir: (l) => {
      lineas.push(JSON.parse(l) as Obj);
      esperando = esperando.filter((e) => {
        if (lineas.length < e.n) return true;
        e.ok();
        return false;
      });
      return true;
    },
  });
  const p = crearRevisiones({
    demonio: urlDemonio,
    origenes: [ORIGEN],
    sesiones,
    idDeSesion: (req) => /(?:^|;\s*)s=([^;]+)/.exec(req.headers.cookie ?? "")?.[1] ?? null,
    registro,
    ...(peticionesPorMinuto === undefined ? {} : { peticionesPorMinuto }),
    ...(plazoSubidaMs === undefined ? {} : { plazoSubidaMs }),
    ...(maxDescarga === undefined ? {} : { maxDescarga }),
    ...(plazoDescargaMs === undefined ? {} : { plazoDescargaMs }),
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

/** El demonio de prueba contesta a un ejemplo con su respuesta; a lo demás, con un resultado vacío. */
function respuestaDe(p: Pedido): Contestacion {
  if (p.ruta.endsWith("/blobs")) return json(BLOB_RESPUESTA.status, BLOB_RESPUESTA.body);
  const c = JSON.parse(p.cuerpo.toString("utf8")) as Obj;
  const e = NUESTROS.find((x) => JSON.stringify(x.request) === JSON.stringify(c));
  return json(200, e?.response ?? { jsonrpc: "2.0", id: c["id"], result: {} });
}

beforeEach(async () => {
  pedidos = [];
  lineas = [];
  esperando = [];
  falloToken = null;
  esperaToken = null;
  alPedirToken = null;
  contestar = respuestaDe;
  demonio = createServer((req, res) => {
    let alCerrar: () => void = () => undefined;
    const p: Pedido = {
      metodo: req.method ?? "",
      ruta: req.url ?? "",
      cabeceras: req.headers,
      cuerpo: Buffer.alloc(0),
      completo: false,
      cerrado: new Promise<void>((ok) => {
        alCerrar = ok;
      }),
    };
    pedidos.push(p);
    const trozos: Buffer[] = [];
    req.on("data", (t: Buffer) => trozos.push(t));
    req.on("close", () => {
      p.cuerpo = Buffer.concat(trozos);
      alCerrar();
    });
    req.on("end", () => {
      p.completo = true;
      p.cuerpo = Buffer.concat(trozos);
      const c = contestar(p);
      if (c.estado === 0) return; // no contesta
      if (c.sinFin === true) res.writeHead(c.estado, c.cabeceras).write(c.cuerpo);
      else res.writeHead(c.estado, c.cabeceras).end(c.cuerpo);
    });
  });
  await new Promise<void>((ok) => demonio.listen(0, "127.0.0.1", ok));
  urlDemonio = new URL(`http://127.0.0.1:${String((demonio.address() as AddressInfo).port)}`);
  vivas = new Map([
    ["s1", { sub: "persona-1", token: "token-1", usuario: "persona.uno" }],
    ["s2", { sub: "persona-2", token: "token-2" }],
  ]);
  await montar();
});
afterEach(async () => {
  await cerrar(bff);
  await cerrar(demonio);
});

interface Respuesta {
  estado: number;
  cuerpo: string;
  cabeceras: IncomingMessage["headers"];
}

/**
 * Un POST como lo hace el editor (o con lo que se cambie). Con `soloCabeceras`, no manda el cuerpo:
 * espera la respuesta tras las cabeceras (un 413 por Content-Length).
 */
function pedir(
  ruta: string,
  cuerpo: string | Buffer | Buffer[],
  o: {
    metodo?: string;
    cabeceras?: Record<string, string | null>;
    soloCabeceras?: boolean;
  } = {},
): Promise<Respuesta> {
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
    let contestada = false;
    const q = request(
      {
        host: "127.0.0.1",
        port: puertoBff,
        path: ruta,
        method: o.metodo ?? "POST",
        headers: cabeceras,
      },
      (r) => {
        contestada = true;
        const trozos: Buffer[] = [];
        r.on("data", (t: Buffer) => trozos.push(t));
        r.on("end", () => {
          ok({
            estado: r.statusCode ?? 0,
            cuerpo: Buffer.concat(trozos).toString("utf8"),
            cabeceras: r.headers,
          });
          if (o.soloCabeceras === true) q.destroy();
        });
      },
    );
    q.on("error", (e) => {
      if (!contestada) mal(e);
    });
    if (o.soloCabeceras === true) {
      q.flushHeaders();
      return;
    }
    if (Array.isArray(cuerpo)) {
      for (const t of cuerpo) q.write(t);
      q.end();
    } else q.end(cuerpo);
  });
}
const revisar = (c: unknown, o?: Parameters<typeof pedir>[2]) =>
  pedir("/_/kb/review", JSON.stringify(c), o);
const subir = (cuerpo: Buffer | Buffer[] = PDF, o: Parameters<typeof pedir>[2] = {}) =>
  pedir(`/_/kb/${KB}/blobs`, cuerpo, {
    ...o,
    cabeceras: {
      "Content-Type": "application/pdf",
      "Content-Digest": DIGEST,
      ...o.cabeceras,
    },
  });

const ESTADO = NUESTROS.find((e) => e.method === "kb/review.status" && "result" in e.response);
const APROBAR = NUESTROS.find((e) => e.method === "kb/review.approve" && "result" in e.response);
if (ESTADO === undefined || APROBAR === undefined) throw new Error("faltan ejemplos");

describe("POST /_/kb/review: lo que llega al demonio y lo que vuelve", () => {
  for (const e of NUESTROS)
    it(`${e.fichero}: ${e.nombre}: a POST /, con el token; la respuesta, sin tocar`, async () => {
      // La de este ejemplo: dos de MAE pueden mandar lo mismo y contestar distinto (request.json, id 9).
      contestar = () => json(200, e.response);
      const r = await revisar(e.request);
      expect(r.estado).toBe(200);
      expect(JSON.parse(r.cuerpo)).toEqual(e.response);
      expect(pedidos).toHaveLength(1);
      const p = pedidos[0];
      expect(p?.metodo).toBe("POST");
      expect(p?.ruta).toBe("/");
      expect(p?.cabeceras.authorization).toBe("Bearer token-1");
      expect(p?.cabeceras.origin).toBe(ORIGEN);
      expect(p?.cabeceras.cookie).toBeUndefined();
      expect(JSON.parse(p?.cuerpo.toString("utf8") ?? "")).toEqual(e.request);
    });

  it("mfa_required y reauthentication_required, con su estado (también uno de negativa) y sus datos", async () => {
    for (const kind of ["mfa_required", "reauthentication_required"]) {
      const e = NUESTROS.find(
        (x) =>
          ((x.response["error"] as Obj | undefined)?.["data"] as Obj | undefined)?.["kind"] ===
          kind,
      );
      for (const estado of [200, 401, 403]) {
        contestar = () => json(estado, e?.response);
        const r = await revisar(e?.request);
        expect(r.estado).toBe(estado);
        expect(JSON.parse(r.cuerpo)).toEqual(e?.response);
      }
    }
  });

  it("el token es el de la sesión de la cookie", async () => {
    await revisar(ESTADO.request, { cabeceras: { Cookie: "s=s2" } });
    expect(pedidos[0]?.cabeceras.authorization).toBe("Bearer token-2");
  });

  it("el cuerpo va vuelto a escribir: con claves repetidas, el demonio ve solo el método comprobado", async () => {
    const crudo = `{"jsonrpc":"2.0","id":1,"method":"kb/review.delete_attachment","method":"kb/review.status","params":{"kb_id":"${KB}","node_id":"n"}}`;
    expect((await pedir("/_/kb/review", crudo)).estado).toBe(200);
    expect(pedidos[0]?.cuerpo.toString("utf8")).toBe(
      `{"jsonrpc":"2.0","id":1,"method":"kb/review.status","params":{"kb_id":"${KB}","node_id":"n"}}`,
    );
  });

  it("una respuesta de más de 256 KiB (una página de eventos) pasa; de más de 1 MiB, no", async () => {
    contestar = () => json(200, { jsonrpc: "2.0", id: 1, result: { x: "a".repeat(300 * 1024) } });
    expect((await revisar(ESTADO.request)).estado).toBe(200);
    contestar = () => json(200, { jsonrpc: "2.0", id: 1, result: { x: "a".repeat(1024 * 1024) } });
    expect((await revisar(ESTADO.request)).estado).toBe(502);
  });

  const malas: [string, () => Contestacion][] = [
    [
      "un cuerpo que no es JSON (su HTML)",
      () => ({ estado: 200, cabeceras: { "Content-Type": "text/html" }, cuerpo: "<html>" }),
    ],
    [
      "HTML con Content-Type de JSON",
      () => ({ estado: 200, cabeceras: { "Content-Type": "application/json" }, cuerpo: "<html>" }),
    ],
    [
      "JSON con otro Content-Type",
      () => ({ estado: 200, cabeceras: { "Content-Type": "text/plain" }, cuerpo: "{}" }),
    ],
    ["una lista", () => json(200, [1])],
    ["una redirección", () => json(302, {}, { Location: "https://otro.example/" })],
  ];
  for (const [nombre, c] of malas)
    it(`${nombre}: 502, sin nada de lo suyo`, async () => {
      contestar = c;
      const r = await revisar(ESTADO.request);
      expect(r.estado).toBe(502);
      expect(r.cuerpo).toBe("");
    });

  it("un demonio caído: 502", async () => {
    await cerrar(demonio);
    expect((await revisar(ESTADO.request)).estado).toBe(502);
  });
});

describe("POST /_/kb/review: lo que se rechaza sin preguntar al demonio", () => {
  const conParams = (params: unknown) => ({ ...ESTADO.request, params });
  const casos: [string, () => Promise<Respuesta>, number][] = [
    ["un GET", () => revisar(ESTADO.request, { metodo: "GET" }), 405],
    ["sin Origin", () => revisar(ESTADO.request, { cabeceras: { Origin: null } }), 403],
    [
      "otro Origin",
      () => revisar(ESTADO.request, { cabeceras: { Origin: "https://otro.example" } }),
      403,
    ],
    ["sin X-Mae-Web", () => revisar(ESTADO.request, { cabeceras: { "X-Mae-Web": null } }), 403],
    [
      "Sec-Fetch-Site same-site",
      () => revisar(ESTADO.request, { cabeceras: { "Sec-Fetch-Site": "same-site" } }),
      403,
    ],
    [
      "un formulario (text/plain)",
      () => revisar(ESTADO.request, { cabeceras: { "Content-Type": "text/plain" } }),
      415,
    ],
    ["sin cookie", () => revisar(ESTADO.request, { cabeceras: { Cookie: null } }), 401],
    [
      "una sesión que no existe",
      () => revisar(ESTADO.request, { cabeceras: { Cookie: "s=nada" } }),
      401,
    ],
    ["un lote (una lista)", () => revisar([ESTADO.request]), 400],
    ["algo que no es JSON", () => pedir("/_/kb/review", "{method: x}"), 400],
    ["sin params", () => revisar({ jsonrpc: "2.0", id: 1, method: "kb/review.status" }), 400],
    ["params en una lista", () => revisar(conParams([KB])), 400],
    ["sin kb_id", () => revisar(conParams({ node_id: "n" })), 400],
    ["un kb_id que no vale", () => revisar(conParams({ kb_id: "../x", node_id: "n" })), 400],
    [
      "un acto con una revisión sin forma de identificador",
      () => revisar({ ...APROBAR.request, params: { kb_id: KB, revision_id: "rv 1; ok" } }),
      400,
    ],
    [
      "un acto con una revisión que no es texto",
      () => revisar({ ...APROBAR.request, params: { kb_id: KB, revision_id: 7 } }),
      400,
    ],
    ["sin método", () => revisar({ jsonrpc: "2.0", id: 1, params: { kb_id: KB } }), 403],
    ["un método de kb/query", () => revisar({ ...ESTADO.request, method: "kb/query.my_kbs" }), 403],
  ];
  for (const [nombre, hacer, estado] of casos)
    it(`${nombre}: ${String(estado)}`, async () => {
      const r = await hacer();
      expect(r.estado).toBe(estado);
      expect(pedidos).toHaveLength(0);
    });

  for (const e of EJEMPLOS.filter((x) => !METODOS_REVISION.has(x.method)))
    it(`${e.method} (fuera de la lista; ${e.nombre}): 403`, async () => {
      expect((await revisar(e.request)).estado).toBe(403);
      expect(pedidos).toHaveLength(0);
    });

  describe("kb/review.my_pending: sin kb_id, y con solo limit y cursor", () => {
    const MIO = { jsonrpc: "2.0", id: 9, method: "kb/review.my_pending" };
    const mios: [string, unknown][] = [
      ["con un kb_id", { kb_id: KB }],
      ["con un kb_id y un limit", { kb_id: KB, limit: 5 }],
      ["con un principal", { principal: "SHA256:otra" }],
      ["con otra clave", { limit: 5, view: "published" }],
      ["un limit en texto", { limit: "5" }],
      ["un limit con decimales", { limit: 1.5 }],
      ["un limit nulo", { limit: null }],
      ["un cursor que no es texto", { cursor: 7 }],
      ["un cursor de más de 1024", { cursor: "c".repeat(1025) }],
      ["params en una lista", [5]],
    ];
    for (const [nombre, params] of mios)
      it(`${nombre}: 400, sin preguntar al demonio`, async () => {
        expect((await revisar({ ...MIO, params })).estado).toBe(400);
        expect(pedidos).toHaveLength(0);
      });

    it("{}, un limit (también 0: lo niega el demonio) y un cursor de hasta 1024: al demonio, tal cual", async () => {
      for (const params of [{}, { limit: 1 }, { limit: 0 }, { cursor: "c".repeat(1024) }]) {
        pedidos = [];
        const cuerpo = { ...MIO, params };
        expect((await revisar(cuerpo)).estado, JSON.stringify(params).slice(0, 40)).toBe(200);
        expect(pedidos).toHaveLength(1);
        expect(JSON.parse(pedidos[0]?.cuerpo.toString("utf8") ?? "")).toEqual(cuerpo);
      }
    });

    it("__proto__ o constructor en los params, tal cual en el JSON: 400, sin preguntar al demonio", async () => {
      for (const clave of ["__proto__", "constructor"]) {
        const crudo = `{"jsonrpc":"2.0","id":1,"method":"kb/review.my_pending","params":{"${clave}":{"kb_id":"${KB}"}}}`;
        expect((await pedir("/_/kb/review", crudo)).estado, clave).toBe(400);
      }
      expect(pedidos).toHaveLength(0);
    });

    it("cualquier clave que no sea limit ni cursor: 400, sin preguntar al demonio", async () => {
      await cerrar(bff);
      await montar(1_000_000);
      await fc.assert(
        fc.asyncProperty(
          fc
            .string({ minLength: 1 })
            .filter((k) => k !== "limit" && k !== "cursor" && k !== "__proto__"),
          fc.jsonValue(),
          async (clave, valor) => {
            pedidos = [];
            const r = await revisar({ ...MIO, params: { limit: 5, [clave]: valor } });
            return r.estado === 400 && pedidos.length === 0;
          },
        ),
      );
    });

    it("los demás métodos siguen pidiendo un kb_id, también con solo limit y cursor", async () => {
      for (const metodo of ["kb/review.pending", "kb/review.in_force", "kb/review.events"]) {
        expect((await revisar({ ...MIO, method: metodo, params: { limit: 5 } })).estado).toBe(400);
      }
      expect(pedidos).toHaveLength(0);
    });
  });

  it("ningún método fuera de la lista llega al demonio", async () => {
    // Una petición por caso: con FC_VECES, más que el tope por persona, que contestaría 429 antes
    // de mirar el método. El tope lo prueba su propia prueba (abajo).
    await cerrar(bff);
    await montar(1_000_000);
    await fc.assert(
      fc.asyncProperty(
        fc.oneof(
          fc.string(),
          fc.string().map((s) => `kb/review.${s}`),
          fc.constantFrom(
            "kb/review.attach_rendered_pdf",
            "kb/review.my_pending",
            "kb/review.STATUS",
            "kb/review.status ",
            "kb/query.get",
            "kb/collection_node_remove",
          ),
        ),
        async (metodo) => {
          fc.pre(!METODOS_REVISION.has(metodo));
          pedidos = [];
          const r = await revisar({ ...ESTADO.request, method: metodo });
          return r.estado === 403 && pedidos.length === 0;
        },
      ),
    );
  });

  it("cada método, solo con los parámetros que manda el editor: uno de más, 400, sin preguntar al demonio", async () => {
    for (const e of NUESTROS) {
      const r = await pedir(
        "/_/kb/review",
        JSON.stringify({ ...e.request, params: { ...(e.request["params"] as Obj), extra: 1 } }),
      );
      expect(r.estado, e.method).toBe(400);
    }
    // Los ejemplos de MAE con campos de la política que la app no cambia (la clasificación, la
    // retención, el segundo factor, los nombres de los grupos): tampoco pasan.
    expect(new Set(FUERA.map((e) => e.method))).toEqual(new Set(["kb/review.set_policy"]));
    // Cuáles quedan fuera no lo decide la función que se prueba:
    // un ejemplo de set_policy está fuera si y solo si trae alguno de estos campos, escritos
    // aquí a mano. Si la función rechazara de más, un ejemplo sin ninguno caería en FUERA y esto falla.
    const NO_LOS_CAMBIA = new Set([
      "approval_requires_mfa",
      "attachment_retention_days",
      "classification_key",
      "classification_lowering_acts",
      "classification_required",
      "draft_readers",
      "forbid_self_approval",
      "group_labels",
      "reauth_max_age_secs",
      "vocabulary_node",
    ]);
    const politicas = EJEMPLOS.filter((e) => e.method === "kb/review.set_policy");
    for (const e of politicas) {
      const claves = Object.keys(e.request["params"] as Obj);
      expect(FUERA.includes(e), claves.join(",")).toBe(claves.some((k) => NO_LOS_CAMBIA.has(k)));
    }
    expect(politicas.filter((e) => NUESTROS.includes(e)).length).toBeGreaterThanOrEqual(2);
    for (const e of FUERA)
      expect((await pedir("/_/kb/review", JSON.stringify(e.request))).estado).toBe(400);
    expect(pedidos).toHaveLength(0);
  });

  it("dentro de las listas de objetos (nodes, reviewers, approvers), una clave de más: 400, sin preguntar al demonio", async () => {
    const pedirRevision = NUESTROS.find((e) => {
      const v = (e.request["params"] as Obj)["nodes"];
      return e.method === "kb/review.request" && Array.isArray(v) && v.length > 0;
    });
    expect(pedirRevision).toBeDefined();
    if (pedirRevision === undefined) return;
    // set_policy, como la manda la app (los ejemplos de MAE con listas llevan campos que no cambia).
    const politica = (campo: string) => ({
      jsonrpc: "2.0",
      id: 1,
      method: "kb/review.set_policy",
      params: { kb_id: KB, reason: "r", [campo]: [{ group: "g" }, { member: "m" }] },
    });
    for (const [base, campo] of [
      [pedirRevision.request, "nodes"],
      [politica("reviewers"), "reviewers"],
      [politica("approvers"), "approvers"],
    ] as const) {
      const params = base["params"] as Obj;
      const lista = params[campo] as Obj[];
      // Tal cual, pasa.
      const antesBien = pedidos.length;
      expect((await pedir("/_/kb/review", JSON.stringify(base))).estado, campo).not.toBe(400);
      expect(pedidos.length, campo).toBe(antesBien + 1);
      for (const raro of [{ ...lista[0], extra: 1 }, { ...lista[0], label: "x" }, ["a"]]) {
        const antes = pedidos.length;
        const r = await pedir(
          "/_/kb/review",
          JSON.stringify({ ...base, params: { ...params, [campo]: [...lista, raro] } }),
        );
        expect(r.estado, `${campo} ${JSON.stringify(raro)}`).toBe(400);
        expect(pedidos.length).toBe(antes);
      }
    }
  });

  it("al demonio llega el cuerpo vuelto a escribir: jsonrpc, id, method y params; otra clave del cuerpo, no", async () => {
    await pedir("/_/kb/review", JSON.stringify({ ...ESTADO.request, extra: { x: 1 }, result: 1 }));
    expect(pedidos).toHaveLength(1);
    const llegado = JSON.parse(pedidos[0]?.cuerpo.toString("utf8") ?? "") as Obj;
    expect(Object.keys(llegado).sort()).toEqual(["id", "jsonrpc", "method", "params"]);
    expect(llegado["params"]).toEqual(ESTADO.request["params"]);
  });

  it("un cuerpo de hasta 64 KiB pasa; de más, 413", async () => {
    const relleno = (n: number) => {
      // El relleno, fuera de params (un parámetro de más no pasa); el servidor vuelve a escribir el
      // cuerpo sin él.
      const base = JSON.stringify({ ...ESTADO.request, relleno: "" });
      return JSON.stringify({
        ...ESTADO.request,
        relleno: "a".repeat(n - Buffer.byteLength(base)),
      });
    };
    expect(Buffer.byteLength(relleno(MAX_REVISION))).toBe(64 * 1024);
    expect((await pedir("/_/kb/review", relleno(MAX_REVISION))).estado).toBe(200);
    expect((await pedir("/_/kb/review", relleno(MAX_REVISION + 1))).estado).toBe(413);
    expect(pedidos).toHaveLength(1);
  });

  it("una sesión cuyo token ya no vale: 401", async () => {
    vivas.set("s1", { sub: "persona-1", token: null });
    expect((await revisar(ESTADO.request)).estado).toBe(401);
    expect(pedidos).toHaveLength(0);
  });

  it("una ruta que no es exactamente la suya no la atiende", async () => {
    for (const ruta of ["/_/kb/review?x=1", "/_/kb/review/", "/_/kb/reviews"])
      expect((await pedir(ruta, JSON.stringify(ESTADO.request))).estado).toBe(404);
    expect(pedidos).toHaveLength(0);
  });

  it("pasado el tope de peticiones, 429 para esa persona, y la otra sigue", async () => {
    await cerrar(bff);
    await montar(3);
    for (let i = 0; i < 3; i++) expect((await revisar(ESTADO.request)).estado).toBe(200);
    expect((await revisar(ESTADO.request)).estado).toBe(429);
    expect((await revisar(ESTADO.request, { cabeceras: { Cookie: "s=s2" } })).estado).toBe(200);
    expect(pedidos).toHaveLength(4);
  });
});

describe("POST /_/kb/<kb>/blobs", () => {
  it("el ejemplo de MAE: a POST /kb/<kb>/blobs, con el token, el PDF y su Content-Digest tal cual", async () => {
    const r = await subir();
    expect(r.estado).toBe(BLOB_RESPUESTA.status);
    expect(JSON.parse(r.cuerpo)).toEqual(BLOB_RESPUESTA.body);
    expect(pedidos).toHaveLength(1);
    const p = pedidos[0];
    expect(p?.ruta).toBe(`/kb/${KB}/blobs`);
    expect(p?.metodo).toBe("POST");
    expect(p?.cabeceras.authorization).toBe("Bearer token-1");
    expect(p?.cabeceras.origin).toBe(ORIGEN);
    expect(p?.cabeceras["content-type"]).toBe("application/pdf");
    expect(p?.cabeceras["content-digest"]).toBe(DIGEST);
    expect(p?.cabeceras.cookie).toBeUndefined();
    expect(p?.cuerpo.equals(PDF)).toBe(true);
    expect(digestDe(PDF)).toBe(DIGEST);
  });

  it("sus negativas (blob_hash_mismatch, quota_exceeded…) pasan con su estado y su cuerpo", async () => {
    for (const n of BLOB["refusals"] as { response: { status: number; body: Obj } }[]) {
      contestar = () => json(n.response.status, n.response.body);
      const r = await subir();
      expect(r.estado).toBe(n.response.status);
      expect(JSON.parse(r.cuerpo)).toEqual(n.response.body);
    }
  });

  it("su HTML, o un cuerpo que no es un objeto JSON: 502", async () => {
    contestar = () => ({ estado: 200, cabeceras: { "Content-Type": "text/html" }, cuerpo: "<p>" });
    expect((await subir()).estado).toBe(502);
    contestar = () => json(200, ["x"]);
    expect((await subir()).estado).toBe(502);
  });

  const casos: [string, Record<string, string | null>, number, string?][] = [
    ["un GET", {}, 405, "GET"],
    ["sin X-Mae-Web", { "X-Mae-Web": null }, 403],
    ["otro Origin", { Origin: "https://otro.example" }, 403],
    ["sin cookie", { Cookie: null }, 401],
    ["JSON", { "Content-Type": "application/json" }, 415],
    ["texto", { "Content-Type": "text/plain" }, 415],
    ["un tipo que empieza igual", { "Content-Type": "application/pdfx" }, 415],
    ["sin Content-Type", { "Content-Type": null }, 415],
    ["sin Content-Digest", { "Content-Digest": null }, 400],
    ["sha-512", { "Content-Digest": DIGEST.replace("sha-256", "sha-512") }, 400],
    ["dos huellas", { "Content-Digest": `${DIGEST}, sha-512=:AAAA:` }, 400],
    ["sin los dos puntos", { "Content-Digest": DIGEST.replaceAll(":", "") }, 400],
    ["la huella en hex", { "Content-Digest": `sha-256=:${"a".repeat(64)}:` }, 400],
    ["una huella corta", { "Content-Digest": "sha-256=:AAAA:" }, 400],
    ["base64 no canónico", { "Content-Digest": `sha-256=:${"A".repeat(42)}B=:` }, 400],
  ];
  for (const [nombre, cabeceras, estado, metodo] of casos)
    it(`${nombre}: ${String(estado)}, nada al demonio`, async () => {
      const r = await subir(PDF, { cabeceras, ...(metodo === undefined ? {} : { metodo }) });
      expect(r.estado).toBe(estado);
      expect(pedidos).toHaveLength(0);
    });

  it("un kb que no vale, u otra ruta: no es suya (404)", async () => {
    for (const ruta of [
      "/_/kb/A_B/blobs",
      "/_/kb/../blobs",
      `/_/kb/${KB}/blobs/`,
      `/_/kb/${KB}/blobs?x=1`,
      `/_/kb/${KB}/x/blobs`,
      "/_/kb//blobs",
    ])
      expect(
        (
          await pedir(ruta, PDF, {
            cabeceras: { "Content-Type": "application/pdf", "Content-Digest": DIGEST },
          })
        ).estado,
      ).toBe(404);
    expect(pedidos).toHaveLength(0);
  });

  it("hasta 10 MiB pasa entero; con un Content-Length de más, 413 sin preguntar al demonio", async () => {
    const justo = Buffer.alloc(MAX_PDF, 0x25);
    const d = digestDe(justo);
    const r = await subir(justo, { cabeceras: { "Content-Digest": d } });
    expect(r.estado).toBe(200);
    expect(pedidos[0]?.cuerpo.length).toBe(MAX_PDF);
    expect(pedidos[0]?.completo).toBe(true);
    pedidos = [];
    const r2 = await subir(Buffer.alloc(0), {
      cabeceras: { "Content-Length": String(MAX_PDF + 1) },
      soloCabeceras: true,
    });
    expect(r2.estado).toBe(413);
    expect(pedidos).toHaveLength(0);
  });

  it("un cuerpo que llega a gotas: pasado el plazo, 408, y el demonio recibe una petición cortada", async () => {
    await cerrar(bff);
    await montar(undefined, 150);
    const estado = await new Promise<number>((ok, mal) => {
      const q = request(
        {
          host: "127.0.0.1",
          port: puertoBff,
          path: `/_/kb/${KB}/blobs`,
          method: "POST",
          headers: {
            Origin: ORIGEN,
            Cookie: "s=s1",
            "X-Mae-Web": "1",
            "Sec-Fetch-Site": "same-origin",
            "Content-Type": "application/pdf",
            "Content-Digest": DIGEST,
            "Content-Length": "1000",
          },
        },
        (r) => {
          r.resume();
          ok(r.statusCode ?? 0);
        },
      );
      q.on("error", () => undefined);
      // Diez bytes y nada más: el resto no llega nunca.
      q.write(Buffer.alloc(10, 0x25));
      setTimeout(() => {
        mal(new Error("sin respuesta"));
      }, 5000).unref();
    });
    expect(estado).toBe(408);
    await pedidos[0]?.cerrado;
    expect(pedidos[0]?.completo).toBe(false);
  });

  it("el Content-Length que llega al demonio, normalizado («0010» → «10»)", async () => {
    const diez = Buffer.alloc(10, 0x25);
    const digest = `sha-256=:${createHash("sha256").update(diez).digest("base64")}:`;
    await subir(diez, { cabeceras: { "Content-Length": "0010", "Content-Digest": digest } });
    expect(pedidos[0]?.cabeceras["content-length"]).toBe("10");
  });

  it("sin Content-Length (a trozos), pasado el tope: 413, y el demonio recibe una petición cortada", async () => {
    const trozo = Buffer.alloc(1024 * 1024, 0x25);
    const trozos = [...Array.from({ length: 10 }, () => trozo), Buffer.from("x")];
    const r = await subir(trozos, { cabeceras: { "Content-Digest": DIGEST } });
    expect(r.estado).toBe(413);
    expect(pedidos).toHaveLength(1);
    await pedidos[0]?.cerrado;
    expect(pedidos[0]?.completo).toBe(false);
    expect(pedidos[0]?.cuerpo.length ?? 0).toBeLessThanOrEqual(MAX_PDF);
  });
});

/** Las líneas de acto del registro. */
const actos = () => lineas.filter((l) => l["evento"] === "acto");

/** El resultado que tiene que tener cada kind en el registro (docs/despliegue.org). */
const DENEGADO = [
  "not_member",
  "role_forbidden",
  "not_reviewer",
  "not_approver",
  "author_cannot_approve",
  "authors_unknown",
  "agent_forbidden",
  "agents_not_assessed",
  "performer_not_satisfied",
  "mfa_required",
  "reauthentication_required",
  "published_view_only",
];
const NO_EXISTE = [
  "unknown_request",
  "unknown_revision",
  "node_not_in_kb",
  "blob_missing",
  "unknown_code",
];
const RECHAZADO = [
  "act_out_of_order",
  "attachment_exists",
  "attachment_type",
  "blob_hash_mismatch",
  "classification_missing",
  "controlled_copy_mismatch",
  "doc_code_taken",
  "e2e_unsupported",
  "invalid_params",
  "invalid_transition",
  "performer_not_person",
  "quota_exceeded",
  "rendered_pdf_mismatch",
  "rendered_pdf_required",
  "retention_below_floor",
  "retention_not_elapsed",
  "review_not_enabled",
  "set_incomplete",
  "signed_pdf_required",
  "source_mismatch",
  "stale_version",
  "tenant_quota_exceeded",
  "vocabulary_violation",
];
/** Error a sabiendas: la configuración del demonio, no la persona ni la petición. */
const ERROR = ["second_factor_unconfigured"];
const resultadoEsperado = (kind: string) =>
  DENEGADO.includes(kind)
    ? "denegado"
    : NO_EXISTE.includes(kind)
      ? "no_existe"
      : RECHAZADO.includes(kind)
        ? "rechazado"
        : "error";

describe("cada negativa de los ejemplos de MAE tiene su resultado dicho", () => {
  it("ninguna cae en «error» sin estar en la lista (una nueva de MAE se decide, no se cuela)", () => {
    const kinds = new Set<string>();
    for (const f of ficherosRevision().values()) {
      for (const sec of ["examples", "refusals"]) {
        for (const e of (f[sec] ?? []) as Obj[]) {
          const r = e["response"] as Obj | undefined;
          const deRpc = ((r?.["error"] as Obj | undefined)?.["data"] as Obj | undefined)?.["kind"];
          const deBlob = (r?.["body"] as Obj | undefined)?.["kind"];
          for (const k of [deRpc, deBlob]) if (typeof k === "string") kinds.add(k);
        }
      }
    }
    expect(kinds.size).toBeGreaterThan(30);
    const sinDecir = [...kinds].filter(
      (k) => ![...DENEGADO, ...NO_EXISTE, ...RECHAZADO, ...ERROR].includes(k),
    );
    expect(sinDecir).toEqual([]);
    for (const k of kinds) expect(resultadoDeTipo(k), k).toBe(resultadoEsperado(k));
    expect(resultadoDeTipo("una_que_aun_no_existe")).toBe("error");
  });
});

/** El objeto de un acto: revision_id, request_id o node_id, por ese orden. */
function objetoEsperado(e: Ejemplo): unknown {
  const p = e.request["params"] as Obj;
  const res = e.response["result"] as Obj | undefined;
  return p["revision_id"] ?? p["request_id"] ?? p["node_id"] ?? res?.["request_id"] ?? null;
}

describe("el registro de actividad", () => {
  for (const e of NUESTROS.filter((x) => !LECTURAS.has(x.method)))
    it(`${e.fichero}: ${e.nombre}: una línea «acto»`, async () => {
      contestar = () => json(200, e.response);
      await revisar(e.request);
      await hastaLineas(1);
      expect(lineas).toHaveLength(1);
      const l = lineas[0] ?? {};
      const err = e.response["error"] as { data: { kind: string } } | undefined;
      expect(l).toMatchObject({
        evento: "acto",
        acto: e.method.slice("kb/review.".length),
        kb: KB,
        objeto: objetoEsperado(e),
        iss: EMISOR,
        sub: "persona-1",
        nombre: "persona.uno",
        sesion: huellaSesion("s1"),
        estado: 200,
        resultado: err === undefined ? "ok" : resultadoEsperado(err.data.kind),
        id_acto: err === undefined ? ((e.response["result"] as Obj)["event_id"] ?? null) : null,
        tipo: err === undefined ? null : err.data.kind,
      });
    });

  it("kb/review.request no nombra objeto: el de la línea es la solicitud que abre", async () => {
    const e = NUESTROS.find((x) => x.method === "kb/review.request" && "result" in x.response);
    await revisar(e?.request);
    await hastaLineas(1);
    expect(lineas[0]?.["objeto"]).toBe("rq-01a7c2");
  });

  it("las lecturas no van al registro", async () => {
    for (const e of NUESTROS.filter((x) => LECTURAS.has(x.method))) await revisar(e.request);
    await revisar(APROBAR.request);
    await hastaLineas(1);
    expect(lineas.map((l) => l["acto"])).toEqual(["approve"]);
  });

  it("un acto cuyo token ya no vale: denegado, 401, con la persona; uno sin sesión no llega a ser acto", async () => {
    vivas.set("s1", { sub: "persona-1", token: null });
    await revisar(APROBAR.request);
    await hastaLineas(1);
    expect(lineas[0]).toMatchObject({
      acto: "approve",
      resultado: "denegado",
      estado: 401,
      sub: "persona-1",
    });
    await revisar(APROBAR.request, { cabeceras: { Cookie: null } });
    await revisar(APROBAR.request);
    await hastaLineas(2);
    expect(lineas).toHaveLength(2);
  });

  it("un acto que el demonio no contesta y el navegador deja: error, sin estado", async () => {
    contestar = () => ({ estado: 0, cabeceras: {}, cuerpo: "" });
    const q = request({
      host: "127.0.0.1",
      port: puertoBff,
      path: "/_/kb/review",
      method: "POST",
      headers: {
        Origin: ORIGEN,
        Cookie: "s=s1",
        "X-Mae-Web": "1",
        "Content-Type": "application/json",
      },
    });
    q.on("error", () => undefined);
    // El acto ya está en el demonio cuando el navegador se va: su línea espera a que acabe esa
    // petición (aquí, el demonio corta), no a que se cierre la respuesta.
    let alDemonio: IncomingMessage | undefined;
    const llego = new Promise<void>((ok) => {
      demonio.once("request", (rq: IncomingMessage) => {
        alDemonio = rq;
        ok();
      });
    });
    q.end(JSON.stringify(APROBAR.request));
    await llego;
    q.destroy();
    let cortado = false;
    setTimeout(() => {
      cortado = true;
      alDemonio?.socket.destroy();
    }, 50);
    await hastaLineas(1);
    expect(cortado).toBe(true);
    expect(lineas[0]).toMatchObject({ acto: "approve", resultado: "error", estado: null });
  });

  it("el id de sesión del demonio (Mae-Activity-Session): en el acto y en la subida, también en una negativa; sin él o con otra forma, contestó sin id", async () => {
    const ID = "abcdefghijklmnopqrstuvwx23";
    const con = (c: Contestacion, v: string) => ({
      ...c,
      cabeceras: { ...c.cabeceras, "Mae-Activity-Session": v },
    });
    contestar = (p) => con(respuestaDe(p), ID);
    await revisar(APROBAR.request);
    await subir();
    contestar = () =>
      con(
        json(200, {
          jsonrpc: "2.0",
          id: 1,
          error: { code: -32603, message: "m", data: { kind: "not_approver" } },
        }),
        ID,
      );
    await revisar(APROBAR.request);
    contestar = () => json(401, { error: "invalid_token" });
    await revisar(APROBAR.request);
    contestar = (p) => con(respuestaDe(p), ID.toUpperCase());
    await revisar(APROBAR.request);
    await hastaLineas(5);
    expect(
      actos().map((l) => [l["acto"], l["resultado"], l["demonio"], l["sesion_demonio"]]),
    ).toEqual([
      ["approve", "ok", "contesto", ID],
      ["subir_pdf", "ok", "contesto", ID],
      ["approve", "denegado", "contesto", ID],
      ["approve", "denegado", "contesto", null],
      ["approve", "ok", "contesto", null],
    ]);
  });

  it("el demonio que no contesta: sin_respuesta; lo negado antes de pasárselo: null", async () => {
    contestar = () => ({ estado: 0, cabeceras: {}, cuerpo: "" });
    const q = request({
      host: "127.0.0.1",
      port: puertoBff,
      path: "/_/kb/review",
      method: "POST",
      headers: {
        Origin: ORIGEN,
        Cookie: "s=s1",
        "X-Mae-Web": "1",
        "Content-Type": "application/json",
      },
    });
    q.on("error", () => undefined);
    // El acto ya está en el demonio cuando el navegador se va: su línea espera a que acabe esa
    // petición (aquí, el demonio corta), no a que se cierre la respuesta.
    let alDemonio: IncomingMessage | undefined;
    const llego = new Promise<void>((ok) => {
      demonio.once("request", (rq: IncomingMessage) => {
        alDemonio = rq;
        ok();
      });
    });
    q.end(JSON.stringify(APROBAR.request));
    await llego;
    q.destroy();
    let cortado = false;
    setTimeout(() => {
      cortado = true;
      alDemonio?.socket.destroy();
    }, 50);
    await hastaLineas(1);
    expect(cortado).toBe(true);
    vivas.set("s1", { sub: "persona-1", token: null });
    await revisar(APROBAR.request);
    await hastaLineas(2);
    expect(actos().map((l) => [l["estado"], l["demonio"], l["sesion_demonio"], l["tipo"]])).toEqual(
      [
        [null, "sin_respuesta", null, null],
        [401, null, null, null],
      ],
    );
  });

  it("una respuesta del demonio que no es un éxito pero trae result: sin id_acto", async () => {
    contestar = () => json(500, APROBAR.response);
    await revisar(APROBAR.request);
    await hastaLineas(1);
    expect(actos().map((l) => [l["resultado"], l["estado"], l["id_acto"]])).toEqual([
      ["error", 500, null],
    ]);
  });

  it("una negativa del escucha (no de JSON-RPC): por su estado", async () => {
    contestar = () => json(401, { error: "invalid_token" });
    await revisar(APROBAR.request);
    contestar = () => json(500, { error: "boom" });
    await revisar(APROBAR.request);
    await hastaLineas(2);
    expect(lineas.map((l) => [l["resultado"], l["estado"]])).toEqual([
      ["denegado", 401],
      ["error", 500],
    ]);
  });

  it("cada kind de ADR-113, con su resultado", async () => {
    await cerrar(bff);
    await montar(1_000_000);
    const kinds = [
      ...DENEGADO,
      ...NO_EXISTE,
      "invalid_transition",
      "stale_version",
      "second_factor_unconfigured",
      "nuevo_kind",
      "Texto Libre",
    ];
    for (const kind of kinds) {
      contestar = () =>
        json(200, { jsonrpc: "2.0", id: 1, error: { code: -32603, message: "m", data: { kind } } });
      await revisar(APROBAR.request);
    }
    await hastaLineas(kinds.length);
    expect(lineas.map((l) => l["resultado"])).toEqual(
      kinds.map((k) => (k === "Texto Libre" ? "error" : resultadoEsperado(k))),
    );
    // El kind, en la línea como palabra fija: el de las listas, «otro» para uno que no está en ellas
    // (también sin forma de identificador): nunca su texto.
    expect(lineas.map((l) => l["tipo"])).toEqual(
      kinds.map((k) => (k === "nuevo_kind" || k === "Texto Libre" ? "otro" : k)),
    );
  });

  it("el kind en la línea: un reto que la persona cumple luego se separa de una negativa que quedó", async () => {
    const reto = (kind: string) => () =>
      json(200, { jsonrpc: "2.0", id: 1, error: { code: -32603, message: "m", data: { kind } } });
    contestar = reto("mfa_required");
    await revisar(APROBAR.request);
    contestar = () => json(200, APROBAR.response);
    await revisar(APROBAR.request);
    contestar = reto("not_approver");
    await revisar(APROBAR.request);
    await hastaLineas(3);
    expect(lineas.map((l) => [l["resultado"], l["tipo"]])).toEqual([
      ["denegado", "mfa_required"],
      ["ok", null],
      ["denegado", "not_approver"],
    ]);
  });

  it("el kind en la línea de una subida: una respuesta buena no lo tiene, aunque traiga un campo kind; uno que no está en las listas, «otro»", async () => {
    contestar = () => json(BLOB_RESPUESTA.status, { ...BLOB_RESPUESTA.body, kind: "not_member" });
    await subir();
    // Y la negativa de la subida con un kind que no está en las listas: «otro».
    contestar = () => json(400, { error: "invalid_request", kind: "nuevo_kind" });
    await subir();
    await hastaLineas(2);
    expect(actos().map((l) => [l["resultado"], l["tipo"]])).toEqual([
      ["ok", null],
      ["error", "otro"],
    ]);
  });

  it("el kind en la línea: nunca lo que no sea una palabra de las listas", async () => {
    const raros: unknown[] = [
      "x".repeat(5000),
      'mfa_required\n{"falso":1}',
      " mfa_required",
      "MFA_REQUIRED",
      42,
      { kind: "mfa_required" },
      ["mfa_required"],
      true,
      "",
    ];
    for (const kind of raros) {
      contestar = () =>
        json(200, { jsonrpc: "2.0", id: 1, error: { code: -32603, message: "m", data: { kind } } });
      await revisar(APROBAR.request);
    }
    // Sin kind: null (también un error sin data, un data sin kind, o un kind null).
    contestar = () => json(200, { jsonrpc: "2.0", id: 1, error: { code: -32603, message: "m" } });
    await revisar(APROBAR.request);
    contestar = () =>
      json(200, { jsonrpc: "2.0", id: 1, error: { code: -32603, message: "m", data: {} } });
    await revisar(APROBAR.request);
    contestar = () =>
      json(200, {
        jsonrpc: "2.0",
        id: 1,
        error: { code: -32603, message: "m", data: { kind: null } },
      });
    await revisar(APROBAR.request);
    await hastaLineas(raros.length + 3);
    expect(lineas.map((l) => l["tipo"])).toEqual([...raros.map(() => "otro"), null, null, null]);
    expect(lineas.map((l) => l["resultado"])).toEqual(lineas.map(() => "error"));
  });

  it("la subida: «subir_pdf», con la huella de Content-Digest en hex y el resultado", async () => {
    await subir();
    contestar = () => json(400, { error: "invalid_request", kind: "blob_hash_mismatch" });
    await subir();
    contestar = () => json(403, { error: "forbidden", kind: "not_member" });
    await subir();
    await hastaLineas(3);
    const hex = createHash("sha256").update(PDF).digest("hex");
    expect(
      actos().map((l) => [
        l["acto"],
        l["kb"],
        l["objeto"],
        l["resultado"],
        l["estado"],
        l["id_acto"],
        l["tipo"],
      ]),
    ).toEqual([
      ["subir_pdf", KB, hex, "ok", 200, null, null],
      ["subir_pdf", KB, hex, "rechazado", 400, null, "blob_hash_mismatch"],
      ["subir_pdf", KB, hex, "denegado", 403, null, "not_member"],
    ]);
    expect(hex).toBe(BLOB_RESPUESTA.body["sha256"]);
  });

  it("una subida negada antes de ver la sesión también va, sin persona; sin Content-Digest, sin objeto", async () => {
    await subir(PDF, { cabeceras: { Cookie: null } });
    await subir(PDF, { cabeceras: { "Content-Digest": null } });
    await subir(PDF, { cabeceras: { "Content-Length": String(MAX_PDF + 1) }, soloCabeceras: true });
    await hastaLineas(3);
    expect(
      lineas.map((l) => [l["sub"], l["objeto"] === null, l["resultado"], l["estado"]]),
    ).toEqual([
      [null, false, "denegado", 401],
      ["persona-1", true, "rechazado", 400],
      ["persona-1", false, "rechazado", 413],
    ]);
  });

  it("nunca texto libre: ni comentarios, ni motivos, ni nombres de conjunto, ni lo que conteste el demonio", async () => {
    await cerrar(bff);
    await montar(1_000_000);
    const actosEj = NUESTROS.filter((x) => !LECTURAS.has(x.method));
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...actosEj),
        fc.string({ unit: "binary", maxLength: 40 }),
        fc.boolean(),
        async (e, resto, bien) => {
          const libre = `ZQXlibre${resto}`;
          lineas = [];
          // Cada texto libre que el método lleva (solo los suyos: otro no pasaría).
          const suyos: readonly string[] =
            PARAMS_REVISION[e.method as keyof typeof PARAMS_REVISION];
          const params = {
            ...(e.request["params"] as Obj),
            ...Object.fromEntries(
              ["reason", "comment", "set_name", "effective_at"]
                .filter((k) => suyos.includes(k))
                .map((k) => [k, libre]),
            ),
          };
          contestar = (p) => {
            const id = (JSON.parse(p.cuerpo.toString("utf8")) as Obj)["id"];
            return bien
              ? json(200, {
                  jsonrpc: "2.0",
                  id,
                  result: { event_id: "ev-1", request_id: "rq-1", note: libre, reason: libre },
                })
              : json(200, {
                  jsonrpc: "2.0",
                  id,
                  error: {
                    code: -32603,
                    message: libre,
                    data: { kind: "invalid_transition", value: libre },
                  },
                });
          };
          const r = await revisar({ ...e.request, params });
          expect(r.estado).toBe(200);
          await hastaLineas(1);
          expect(lineas).toHaveLength(1);
          const texto = JSON.stringify(lineas);
          expect(texto).not.toContain("ZQXlibre");
          expect(lineas[0]?.["resultado"]).toBe(bien ? "ok" : "rechazado");
        },
      ),
    );
  });
});

describe("la descarga de un adjunto (GET y HEAD /_/kb/<kb>/blobs/<sha256>)", () => {
  const HUELLA_PDF = createHash("sha256").update(PDF).digest("hex");
  const RUTA = `/_/kb/${KB}/blobs/${HUELLA_PDF}`;
  /** Lo que manda la página: fetch del mismo origen (sin Origin, sin Content-Type). */
  const bajar = (o: Parameters<typeof pedir>[2] = {}) =>
    pedir(RUTA, "", {
      metodo: "GET",
      ...o,
      cabeceras: { Origin: null, "Content-Type": null, ...o.cabeceras },
    });
  /** El PDF del demonio, con cabeceras suyas que no tienen que pasar. */
  const pdfDelDemonio = (mas: Record<string, string> = {}): Contestacion => ({
    estado: 200,
    cabeceras: {
      "Content-Type": "application/pdf",
      "Content-Length": String(PDF.length),
      ETag: '"e1"',
      "Content-Disposition": "inline",
      "Set-Cookie": "x=y",
      "Access-Control-Allow-Origin": "*",
      ...mas,
    },
    cuerpo: PDF.toString("utf8"),
  });
  const descargas = () => lineas.filter((l) => l["pagina"] === "adjunto");
  /** Una descarga a mano: su estado y si acabó entera (una cortada a medias no acaba). */
  const bajarCruda = () =>
    new Promise<{ estado: number; entera: boolean }>((ok) => {
      const q = request(
        {
          host: "127.0.0.1",
          port: puertoBff,
          path: RUTA,
          method: "GET",
          headers: { Cookie: "s=s1", "X-Mae-Web": "1", "Sec-Fetch-Site": "same-origin" },
        },
        (r) => {
          let entera = false;
          r.on("data", () => undefined);
          r.on("end", () => {
            entera = true;
          });
          r.on("error", () => undefined);
          r.on("close", () => {
            ok({ estado: r.statusCode ?? 0, entera });
          });
        },
      );
      q.on("error", () => {
        ok({ estado: 0, entera: false });
      });
      q.end();
    });

  it("200: el PDF tal cual, con las cabeceras de aquí (una descarga, en un sandbox, que no se guarda); al demonio, con el token y sin la cookie", async () => {
    contestar = (p) => (p.ruta.includes("/blobs/") ? pdfDelDemonio() : respuestaDe(p));
    const r = await bajar();
    expect(r.estado).toBe(200);
    expect(r.cuerpo).toBe(PDF.toString("utf8"));
    expect(r.cabeceras["content-type"]).toBe("application/pdf");
    expect(r.cabeceras["content-length"]).toBe(String(PDF.length));
    expect(r.cabeceras["content-disposition"]).toBe(`attachment; filename="${HUELLA_PDF}.pdf"`);
    expect(r.cabeceras["x-content-type-options"]).toBe("nosniff");
    expect(r.cabeceras["content-security-policy"]).toBe("sandbox; default-src 'none'");
    expect(r.cabeceras["cache-control"]).toBe("private, no-store");
    expect(r.cabeceras["etag"]).toBeUndefined();
    expect(r.cabeceras["set-cookie"]).toBeUndefined();
    expect(r.cabeceras["access-control-allow-origin"]).toBeUndefined();
    const p = pedidos.at(-1);
    expect(p?.metodo).toBe("GET");
    expect(p?.ruta).toBe(`/kb/${KB}/blobs/${HUELLA_PDF}`);
    expect(p?.cabeceras["authorization"]).toBe("Bearer token-1");
    expect(p?.cabeceras["cookie"]).toBeUndefined();
  });

  it("HEAD: las cabeceras, sin cuerpo; If-None-Match no pasa (no hay 304: no se guarda)", async () => {
    contestar = () => pdfDelDemonio();
    const h = await bajar({ metodo: "HEAD" });
    expect(h.estado).toBe(200);
    expect(h.cuerpo).toBe("");
    expect(h.cabeceras["content-length"]).toBe(String(PDF.length));
    expect(pedidos.at(-1)?.metodo).toBe("HEAD");
    const n = await bajar({ cabeceras: { "If-None-Match": '"e1"' } });
    expect(n.estado).toBe(200);
    expect(pedidos.at(-1)?.cabeceras["if-none-match"]).toBeUndefined();
  });

  it("lo que no empieza como un PDF, o es más corto que su firma: 502, sin su cuerpo", async () => {
    for (const cuerpo of ["<html><script>x</script>", "%PD", ""]) {
      contestar = () => {
        const c = pdfDelDemonio();
        delete c.cabeceras["Content-Length"];
        return { ...c, cuerpo };
      };
      const r = await bajar();
      expect(r.estado, JSON.stringify(cuerpo)).toBe(502);
      expect(r.cuerpo).not.toContain("script");
    }
  });

  it("como mucho MAX_DESCARGAS_POR_PERSONA a la vez: la siguiente, 429 sin preguntar al demonio", async () => {
    contestar = () => ({ estado: 0, cabeceras: {}, cuerpo: "" });
    const abiertas: ReturnType<typeof request>[] = [];
    for (let i = 0; i < 4; i++) {
      const llego = new Promise<void>((ok) => {
        demonio.once("request", () => {
          ok();
        });
      });
      const q = request({
        host: "127.0.0.1",
        port: puertoBff,
        path: RUTA,
        method: "GET",
        headers: { Cookie: "s=s1", "X-Mae-Web": "1", "Sec-Fetch-Site": "same-origin" },
      });
      q.on("error", () => undefined);
      q.end();
      abiertas.push(q);
      await llego;
    }
    const antes = pedidos.length;
    expect((await bajar()).estado).toBe(429);
    expect(pedidos.length).toBe(antes);
    // Otra persona, no.
    contestar = () => pdfDelDemonio();
    expect((await bajar({ cabeceras: { Cookie: "s=s2" } })).estado).toBe(200);
    for (const q of abiertas) q.destroy();
    // Al irse, deja sitio.
    await hastaLineas(lineas.length + 4);
    expect((await bajar()).estado).toBe(200);
  });

  it("una descarga que no acaba en su plazo: se corta, y la lectura es un error", async () => {
    await cerrar(bff);
    await montar(undefined, undefined, undefined, 50);
    contestar = () => {
      const c = pdfDelDemonio();
      delete c.cabeceras["Content-Length"];
      return { ...c, sinFin: true };
    };
    expect(await bajarCruda()).toEqual({ estado: 200, entera: false });
    await hastaLineas(1);
    expect(descargas().at(-1)).toMatchObject({ resultado: "error", estado: 200 });
  });

  it("lo que no dice ser un PDF, o pasa del tope que declara: 502, sin su cuerpo", async () => {
    for (const mas of [
      { "Content-Type": "text/html" },
      { "Content-Type": "application/pdfx" },
      { "Content-Length": String(32 * 1024 * 1024 + 1) },
    ]) {
      // Con la firma de un PDF: lo que lo para es el tipo, o el tamaño que declara.
      contestar = () => ({ ...pdfDelDemonio(mas), cuerpo: "%PDF-1.7 <script>x</script>" });
      const r = await bajar();
      expect(r.estado, JSON.stringify(mas)).toBe(502);
      expect(r.cuerpo).not.toContain("script");
    }
  });

  it("pasado el tope antes de mandar nada (sin Content-Length): 502, y la lectura es un error", async () => {
    await cerrar(bff);
    await montar(undefined, undefined, 8);
    contestar = () => {
      const c = pdfDelDemonio();
      delete c.cabeceras["Content-Length"];
      return { ...c, cuerpo: "%PDF-1.7 y mucho más" };
    };
    expect(await bajarCruda()).toEqual({ estado: 502, entera: true });
    await hastaLineas(1);
    expect(descargas().at(-1)).toMatchObject({ resultado: "error", estado: 502 });
  });

  it("las negativas del demonio: 401, 403 not_member y 404 blob_missing con su objeto; 405 y lo demás", async () => {
    for (const [del, estado, kind] of [
      [401, 401, undefined],
      [403, 403, "not_member"],
      [404, 404, "blob_missing"],
      [405, 405, undefined],
      [500, 502, undefined],
      [302, 502, undefined],
    ] as const) {
      const cuerpo = kind === undefined ? { error: "x" } : { error: { data: { kind } } };
      contestar = () => json(del, cuerpo);
      const r = await bajar();
      expect(r.estado, String(del)).toBe(estado);
      if (estado === 502) expect(r.cuerpo).toBe("");
      else expect(JSON.parse(r.cuerpo)).toEqual(cuerpo);
    }
  });

  it("las guardas: sin X-Mae-Web, de otro origen o de otro sitio, 403; sin sesión, 401; otro método, 405; sin preguntar al demonio", async () => {
    contestar = () => pdfDelDemonio();
    const antes = pedidos.length;
    expect((await bajar({ cabeceras: { "X-Mae-Web": null } })).estado).toBe(403);
    expect((await bajar({ cabeceras: { Origin: "https://otro.example" } })).estado).toBe(403);
    expect((await bajar({ cabeceras: { "Sec-Fetch-Site": "cross-site" } })).estado).toBe(403);
    expect((await bajar({ cabeceras: { "Sec-Fetch-Site": "same-site" } })).estado).toBe(403);
    expect((await bajar({ cabeceras: { Cookie: null } })).estado).toBe(401);
    expect((await bajar({ metodo: "DELETE" })).estado).toBe(405);
    expect((await bajar({ metodo: "POST" })).estado).toBe(405);
    expect(pedidos.length).toBe(antes);
    // Con el Origin del editor (un navegador que lo manda), pasa.
    expect((await bajar({ cabeceras: { Origin: ORIGEN } })).estado).toBe(200);
  });

  it("con el tope de peticiones de la persona: 429, sin preguntar al demonio", async () => {
    await cerrar(bff);
    await montar(1);
    contestar = () => pdfDelDemonio();
    expect((await bajar()).estado).toBe(200);
    const antes = pedidos.length;
    expect((await bajar()).estado).toBe(429);
    expect(pedidos.length).toBe(antes);
  });

  it("el demonio que no contesta y el navegador que se va: un error, sin estado, «sin_respuesta»", async () => {
    contestar = () => ({ estado: 0, cabeceras: {}, cuerpo: "" });
    const q = request({
      host: "127.0.0.1",
      port: puertoBff,
      path: RUTA,
      method: "GET",
      headers: { Cookie: "s=s1", "X-Mae-Web": "1", "Sec-Fetch-Site": "same-origin" },
    });
    q.on("error", () => undefined);
    const llego = new Promise<void>((ok) => {
      demonio.once("request", () => {
        ok();
      });
    });
    q.end();
    await llego;
    q.destroy();
    await hastaLineas(1);
    expect(descargas().at(-1)).toMatchObject({
      resultado: "error",
      estado: null,
      demonio: "sin_respuesta",
    });
  });

  it("una huella o una KB sin su forma: no es esta ruta", async () => {
    for (const ruta of [
      `/_/kb/${KB}/blobs/${HUELLA_PDF.toUpperCase()}`,
      `/_/kb/${KB}/blobs/${HUELLA_PDF.slice(1)}`,
      `/_/kb/${KB}/blobs/${HUELLA_PDF}/x`,
      `/_/kb/${KB}/blobs/${HUELLA_PDF}?a=1`,
      `/_/kb/No-Vale/blobs/${HUELLA_PDF}`,
      `/_/kb/..%2f/blobs/${HUELLA_PDF}`,
    ]) {
      const r = await pedir(ruta, "", { metodo: "GET" });
      expect(r.estado, ruta).toBe(404);
    }
  });

  it("al registro: una lectura «adjunto» con la huella, lo que se mandó y lo que dijo el demonio", async () => {
    contestar = () => pdfDelDemonio({ "Mae-Activity-Session": "abcdefghijklmnopqrstuvwx23" });
    await bajar();
    contestar = () => json(403, { error: { data: { kind: "not_member" } } });
    await bajar();
    await bajar({ cabeceras: { Cookie: null } });
    await hastaLineas(3);
    expect(
      descargas().map((l) => [
        l["evento"],
        l["kb"],
        l["objeto"],
        l["sub"],
        l["resultado"],
        l["estado"],
        l["demonio"],
        l["sesion_demonio"],
      ]),
    ).toEqual([
      ["lectura", KB, HUELLA_PDF, "persona-1", "ok", 200, "contesto", "abcdefghijklmnopqrstuvwx23"],
      ["lectura", KB, HUELLA_PDF, "persona-1", "denegado", 403, "contesto", null],
      ["lectura", KB, HUELLA_PDF, null, "denegado", 401, null, null],
    ]);
  });
});

describe("una imagen de una página (GET /_/kb/<kb>/blobs/<sha256>, sin X-Mae-Web)", () => {
  // Lo que el demonio guarda de una imagen (en ASCII: el demonio de prueba manda texto; el servidor
  // no mira los bytes de una imagen, solo el tipo que da el demonio) y un SVG con un guion.
  const PNG = Buffer.from("bytes de una imagen");
  const SVG = Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script><rect width="1" height="1"/></svg>',
  );
  const HUELLA = createHash("sha256").update(PNG).digest("hex");
  const RUTA = `/_/kb/${KB}/blobs/${HUELLA}`;
  /** Lo que manda un <img> del marco de la página: del mismo origen, sin Origin ni X-Mae-Web. */
  const ver = (o: Parameters<typeof pedir>[2] = {}) =>
    pedir(RUTA, "", {
      metodo: "GET",
      ...o,
      cabeceras: {
        Origin: null,
        "Content-Type": null,
        "X-Mae-Web": null,
        "Sec-Fetch-Dest": "image",
        ...o.cabeceras,
      },
    });
  /** La imagen del demonio, con cabeceras suyas que no tienen que pasar. */
  const delDemonio = (tipo: string, cuerpo: Buffer, mas: Record<string, string> = {}) => ({
    estado: 200,
    cabeceras: {
      "Content-Type": tipo,
      "Content-Length": String(cuerpo.length),
      ETag: '"e1"',
      "Cache-Control": "private, max-age=31536000, immutable",
      "Content-Security-Policy": "sandbox; default-src 'none'",
      "Set-Cookie": "x=y",
      "Access-Control-Allow-Origin": "*",
      ...mas,
    },
    cuerpo: cuerpo.toString("utf8"),
  });
  const imagenes = () => lineas.filter((l) => l["pagina"] === "adjunto");

  it("una imagen no cuenta como actividad de la sesión; el enlace que abre la persona, sí", async () => {
    contestar = () => delDemonio("image/png", PNG);
    actividades.length = 0;
    await ver();
    await ver({ cabeceras: { "Sec-Fetch-Dest": "document" } });
    expect(actividades).toEqual([false, true]);
  });

  it("200: la imagen tal cual, con su tipo y las cabeceras de aquí (nosniff, sandbox, sin guardar); al demonio, con el token de la persona y sin la cookie", async () => {
    for (const [tipo, ext] of [
      ["image/png", "png"],
      ["image/jpeg", "jpg"],
      ["image/gif", "gif"],
      ["image/webp", "webp"],
    ] as const) {
      contestar = () => delDemonio(`${tipo}; x=y`, PNG);
      const r = await ver();
      expect(r.estado, tipo).toBe(200);
      expect(r.cuerpo).toBe(PNG.toString("utf8"));
      expect(r.cabeceras["content-type"]).toBe(tipo);
      expect(r.cabeceras["content-length"]).toBe(String(PNG.length));
      expect(r.cabeceras["content-disposition"]).toBe(`inline; filename="${HUELLA}.${ext}"`);
      expect(r.cabeceras["x-content-type-options"]).toBe("nosniff");
      expect(r.cabeceras["content-security-policy"]).toBe("sandbox; default-src 'none'");
      expect(r.cabeceras["cache-control"]).toBe("private, no-store");
      expect(r.cabeceras["cross-origin-resource-policy"]).toBe("same-origin");
      expect(r.cabeceras["etag"]).toBeUndefined();
      expect(r.cabeceras["set-cookie"]).toBeUndefined();
      expect(r.cabeceras["access-control-allow-origin"]).toBeUndefined();
      const p = pedidos.at(-1);
      expect(p?.ruta).toBe(`/kb/${KB}/blobs/${HUELLA}`);
      // El token de quien lee, nunca otro: el demonio decide con él si puede leer la KB.
      expect(p?.cabeceras["authorization"]).toBe("Bearer token-1");
      expect(p?.cabeceras["cookie"]).toBeUndefined();
    }
    // Otra persona, con su token.
    await ver({ cabeceras: { Cookie: "s=s2" } });
    expect(pedidos.at(-1)?.cabeceras["authorization"]).toBe("Bearer token-2");
  });

  it("un SVG con un guion no puede ejecutarlo: nosniff, CSP con sandbox y nada de fuera, y como descarga si se abre solo", async () => {
    contestar = () => delDemonio("image/svg+xml", SVG);
    for (const destino of ["image", "document"]) {
      const r = await ver({ cabeceras: { "Sec-Fetch-Dest": destino } });
      expect(r.estado).toBe(200);
      expect(r.cabeceras["content-type"]).toBe("image/svg+xml");
      expect(r.cabeceras["x-content-type-options"]).toBe("nosniff");
      expect(r.cabeceras["content-security-policy"]).toBe(
        "sandbox; default-src 'none'; style-src 'unsafe-inline'",
      );
      expect(r.cabeceras["content-disposition"]).toBe(`attachment; filename="${HUELLA}.svg"`);
    }
  });

  it("de una KB que no puede leer (403 not_member), una que no existe (404), otro tipo (un PDF, HTML) o 405: el mismo 404 vacío", async () => {
    const respuestas: [number, string, string][] = [];
    for (const c of [
      json(403, { error: "not_member", kind: "not_member" }),
      json(404, { error: "blob_missing", kind: "blob_missing" }),
      json(405, { error: "x" }),
      delDemonio("application/pdf", Buffer.from("%PDF-1.7")),
      delDemonio("text/html", Buffer.from("<script>x</script>")),
      delDemonio("image/avif", PNG),
      delDemonio("", PNG),
    ]) {
      contestar = () => c;
      const r = await ver();
      respuestas.push([r.estado, r.cuerpo, String(r.cabeceras["content-type"])]);
    }
    expect(new Set(respuestas.map((r) => JSON.stringify(r))).size).toBe(1);
    expect(respuestas[0]).toEqual([404, "", "application/json"]);
    // Al registro, la verdad: la negada, negada; las demás, como no existentes.
    await hastaLineas(7);
    expect(imagenes().map((l) => [l["resultado"], l["estado"]])).toEqual([
      ["denegado", 404],
      ["no_existe", 404],
      ["no_existe", 404],
      ["no_existe", 404],
      ["no_existe", 404],
      ["no_existe", 404],
      ["no_existe", 404],
    ]);
  });

  it("el token que ya no vale: 401 (no dice nada del adjunto); lo demás del demonio, 502", async () => {
    contestar = () => json(401, { error: "invalid_token" });
    expect(await ver()).toMatchObject({ estado: 401, cuerpo: "" });
    contestar = () => json(500, { error: "x" });
    expect((await ver()).estado).toBe(502);
  });

  it("las guardas: sin Sec-Fetch-Site, de otro sitio, de otro origen, o para algo que no es pintarla o abrirla, 403 sin preguntar al demonio", async () => {
    contestar = () => delDemonio("image/png", PNG);
    const antes = pedidos.length;
    expect((await ver({ cabeceras: { "Sec-Fetch-Site": null } })).estado).toBe(403);
    expect((await ver({ cabeceras: { "Sec-Fetch-Site": "same-site" } })).estado).toBe(403);
    expect((await ver({ cabeceras: { "Sec-Fetch-Site": "cross-site" } })).estado).toBe(403);
    expect((await ver({ cabeceras: { "Sec-Fetch-Site": "none" } })).estado).toBe(403);
    expect((await ver({ cabeceras: { Origin: "https://otro.example" } })).estado).toBe(403);
    for (const destino of [null, "empty", "iframe", "object", "embed", "script", "style"])
      expect(
        (await ver({ cabeceras: { "Sec-Fetch-Dest": destino } })).estado,
        String(destino),
      ).toBe(403);
    expect((await ver({ cabeceras: { Cookie: null } })).estado).toBe(401);
    expect(pedidos.length).toBe(antes);
    expect((await ver()).estado).toBe(200);
  });

  it("por esta vía no sale un PDF; con X-Mae-Web (la descarga de siempre), una imagen tampoco", async () => {
    contestar = () => delDemonio("application/pdf", Buffer.from("%PDF-1.7"));
    expect((await ver()).estado).toBe(404);
    contestar = () => delDemonio("image/png", PNG);
    expect((await ver({ cabeceras: { "X-Mae-Web": "1" } })).estado).toBe(502);
  });

  // Una descarga de una página ([[attachment:x.pdf]]), un enlace que se abre en otra pestaña.
  /** Lo que manda el navegador al abrir un enlace de la página: del mismo origen, Sec-Fetch-Dest document. */
  const abrir = (o: Parameters<typeof pedir>[2] = {}) =>
    ver({ ...o, cabeceras: { "Sec-Fetch-Dest": "document", ...o.cabeceras } });
  // Solo ASCII: el demonio de prueba y pedir() pasan el cuerpo como texto UTF-8.
  const PDF = Buffer.from("%PDF-1.7\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n");

  it("un enlace que se abre da el PDF entero, los mismos bytes, como descarga, con las cabeceras de aquí", async () => {
    contestar = () => delDemonio("application/pdf", PDF);
    const r = await abrir();
    expect(r.estado).toBe(200);
    expect(createHash("sha256").update(Buffer.from(r.cuerpo)).digest("hex")).toBe(
      createHash("sha256").update(PDF).digest("hex"),
    );
    expect(r.cabeceras).toMatchObject({
      "content-type": "application/pdf",
      "content-disposition": `attachment; filename="${HUELLA}.pdf"`,
      "x-content-type-options": "nosniff",
      "content-security-policy": "sandbox; default-src 'none'",
      "cache-control": "private, no-store",
    });
    expect(r.cabeceras["set-cookie"]).toBeUndefined();
    expect(r.cabeceras["access-control-allow-origin"]).toBeUndefined();
    // Y la imagen, abierta en su pestaña, sigue como antes.
    contestar = () => delDemonio("image/png", PNG);
    expect((await abrir()).estado).toBe(200);
  });

  it("lo que no es un PDF de verdad (su tipo o sus primeros bytes), y cualquier otro tipo, no sale", async () => {
    contestar = () => delDemonio("application/pdf", Buffer.from("<html>no</html>"));
    expect((await abrir()).estado).toBe(502);
    for (const tipo of ["text/html", "application/octet-stream", "application/json", ""]) {
      contestar = () => delDemonio(tipo, PDF);
      expect(await abrir(), tipo).toMatchObject({ estado: 404, cuerpo: "" });
    }
  });

  it("quien no puede leer la KB recibe el mismo 404 vacío que por un adjunto que no existe; al registro, denegado", async () => {
    contestar = () => json(404, { error: "blob_missing" });
    const falta = await abrir();
    contestar = () => json(403, { error: "access_denied", kind: "not_member" });
    const negada = await abrir();
    expect(negada).toMatchObject({ estado: 404, cuerpo: "" });
    expect(negada.cuerpo).toBe(falta.cuerpo);
    expect(negada.estado).toBe(falta.estado);
    expect(imagenes().at(-1)).toMatchObject({ resultado: "denegado", objeto: HUELLA });
  });

  it("abrir de otro sitio, o sin Sec-Fetch-Site, 403 sin preguntar al demonio", async () => {
    contestar = () => delDemonio("application/pdf", PDF);
    const antes = pedidos.length;
    for (const sitio of [null, "same-site", "cross-site", "none"])
      expect((await abrir({ cabeceras: { "Sec-Fetch-Site": sitio } })).estado, String(sitio)).toBe(
        403,
      );
    expect((await abrir({ cabeceras: { Origin: "https://otro.example" } })).estado).toBe(403);
    expect(pedidos.length).toBe(antes);
  });

  it("qué se da a quién (downloadKind): el editor, solo un PDF; un <img>, solo una imagen; un enlace, los dos", () => {
    for (const tipo of ["image/png", "image/jpeg", "image/gif", "image/webp", "image/svg+xml"]) {
      expect(downloadKind("editor", tipo)).toBeNull();
      expect(downloadKind("image", tipo)).toBe("image");
      expect(downloadKind("link", tipo)).toBe("image");
    }
    expect(downloadKind("editor", "application/pdf")).toBe("pdf");
    expect(downloadKind("image", "application/pdf")).toBeNull();
    expect(downloadKind("link", "application/pdf")).toBe("pdf");
    for (const tipo of ["text/html", "image/bmp", "application/octet-stream", ""])
      for (const modo of ["editor", "image", "link"] as const)
        expect(downloadKind(modo, tipo), `${modo} ${tipo}`).toBeNull();
  });

  it("como mucho MAX_IMAGENES_POR_PERSONA (16) a la vez, aparte de las descargas: la siguiente, 429", async () => {
    contestar = () => ({ estado: 0, cabeceras: {}, cuerpo: "" });
    const abiertas: ReturnType<typeof request>[] = [];
    for (let i = 0; i < 16; i++) {
      const llego = new Promise<void>((ok) => {
        demonio.once("request", () => {
          ok();
        });
      });
      const q = request({
        host: "127.0.0.1",
        port: puertoBff,
        path: RUTA,
        method: "GET",
        headers: { Cookie: "s=s1", "Sec-Fetch-Site": "same-origin", "Sec-Fetch-Dest": "image" },
      });
      q.on("error", () => undefined);
      q.end();
      abiertas.push(q);
      await llego;
    }
    const antes = pedidos.length;
    expect((await ver()).estado).toBe(429);
    expect(pedidos.length).toBe(antes);
    // Las descargas de la persona siguen: tienen su propio tope.
    contestar = () => ({
      estado: 200,
      cabeceras: { "Content-Type": "application/pdf" },
      cuerpo: "%PDF-1.7",
    });
    expect(
      (await pedir(RUTA, "", { metodo: "GET", cabeceras: { Origin: null, "Content-Type": null } }))
        .estado,
    ).toBe(200);
    for (const q of abiertas) q.destroy();
  });
});

describe("un fallo interno", () => {
  const consulta = {
    jsonrpc: "2.0",
    id: 1,
    method: "kb/review.status",
    params: { kb_id: KB, node_id: "n" },
  };
  it.each([
    ["revisiones", () => pedir("/_/kb/review", JSON.stringify(consulta))],
    ["subida", () => subir()],
    ["descarga", () => pedir(`/_/kb/${KB}/blobs/${"a".repeat(64)}`, "", { metodo: "GET" })],
  ] as const)(
    "en %s: 502, y al registro de estado su clase, sin el mensaje",
    async (donde, hacer) => {
      const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
      try {
        falloToken = new TypeError("texto-reservado");
        expect((await hacer()).estado).toBe(502);
        expect(error.mock.calls).toEqual([[`servidor: ${donde}: TypeError`]]);
      } finally {
        error.mockRestore();
      }
    },
  );
});

// La línea de lo que llegó al demonio se escribe porque llegó, por donde acabe la petición al
// demonio: nunca la deja sin escribir que el navegador se vaya, ni que su respuesta no emita «close»
// (dos peticiones en tubería y la conexión cortada).
describe("la línea de lo que llegó al demonio, aunque el navegador se vaya", () => {
  /** Las respuestas del demonio que se retienen (contestar con estado 0), para contestarlas después. */
  let retenidas: ServerResponse[] = [];
  let hayRetenidas: { n: number; ok: () => void } | null = null;
  const retener = (_rq: IncomingMessage, rs: ServerResponse) => {
    retenidas.push(rs);
    if (hayRetenidas !== null && retenidas.length >= hayRetenidas.n) hayRetenidas.ok();
  };
  const hastaRetenidas = (n: number) =>
    retenidas.length >= n
      ? Promise.resolve()
      : new Promise<void>((ok) => {
          hayRetenidas = { n, ok };
        });
  beforeEach(() => {
    retenidas = [];
    hayRetenidas = null;
    contestar = () => ({ estado: 0, cabeceras: {}, cuerpo: "" });
    demonio.on("request", retener);
  });
  afterEach(() => {
    demonio.off("request", retener);
  });

  /** Abre una conexión con el servidor, manda `crudo` tal cual y devuelve cómo cortarla. */
  const enTuberia = async (crudo: string): Promise<{ cortar: () => Promise<void> }> => {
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
    sock.write(crudo);
    return {
      cortar: async () => {
        sock.destroy();
        await cerradoEnElServidor;
      },
    };
  };
  const acto = (cuerpo: string) =>
    `POST /_/kb/review HTTP/1.1\r\nHost: 127.0.0.1\r\nOrigin: ${ORIGEN}\r\nCookie: s=s1\r\n` +
    `X-Mae-Web: 1\r\nContent-Type: application/json\r\nContent-Length: ${String(Buffer.byteLength(cuerpo))}\r\n\r\n${cuerpo}`;

  it("dos actos en tubería, la conexión cortada cuando ya están en el demonio: dos líneas, con lo que contestó", async () => {
    const cuerpo = JSON.stringify(APROBAR.request);
    const c = await enTuberia(acto(cuerpo) + acto(cuerpo));
    await hastaRetenidas(2);
    await c.cortar();
    // El primero sale bien en el demonio; el segundo lo niega: el resultado es el del acto (su kind
    // primero), sin estado (al navegador no le llegó) y con «contesto».
    retenidas[0]
      ?.writeHead(200, { "Content-Type": "application/json" })
      .end(JSON.stringify(APROBAR.response));
    retenidas[1]?.writeHead(200, { "Content-Type": "application/json" }).end(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        error: { code: -32603, message: "m", data: { kind: "not_approver" } },
      }),
    );
    await hastaLineas(2);
    const idDelDemonio = (APROBAR.response["result"] as Obj)["event_id"];
    expect(typeof idDelDemonio).toBe("string");
    expect(
      actos()
        .map((l) => [
          l["acto"],
          l["resultado"],
          l["estado"],
          l["demonio"],
          l["id_acto"],
          l["tipo"],
          l["ip"],
        ])
        .sort((a, b) => String(a[1]).localeCompare(String(b[1]))),
    ).toEqual([
      ["approve", "denegado", null, "contesto", null, "not_approver", "127.0.0.1"],
      ["approve", "ok", null, "contesto", idDelDemonio, null, "127.0.0.1"],
    ]);
  });

  it("dos actos en tubería y la conexión cortada antes de pasarlos: ninguno llega al demonio, y los dos van al registro", async () => {
    let soltar = (): void => undefined;
    esperaToken = new Promise<void>((ok) => {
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
    };
    const cuerpo = JSON.stringify(APROBAR.request);
    const c = await enTuberia(acto(cuerpo) + acto(cuerpo));
    await ambas;
    await c.cortar();
    soltar();
    await hastaLineas(2);
    expect(pedidos).toHaveLength(0);
    expect(actos().map((l) => [l["acto"], l["resultado"], l["estado"], l["demonio"]])).toEqual([
      ["approve", "error", null, null],
      ["approve", "error", null, null],
    ]);
  });

  it("un acto que llegó al demonio y el navegador se va: la línea espera a lo que contesta, no al cierre", async () => {
    const c = await enTuberia(acto(JSON.stringify(APROBAR.request)));
    await hastaRetenidas(1);
    await c.cortar();
    // Ya sin navegador, el demonio contesta: la línea lo dice (antes salía al cerrarse, sin ello).
    retenidas[0]
      ?.writeHead(200, { "Content-Type": "application/json" })
      .end(JSON.stringify(APROBAR.response));
    await hastaLineas(1);
    expect(actos().map((l) => [l["resultado"], l["estado"], l["demonio"]])).toEqual([
      ["ok", null, "contesto"],
    ]);
  });

  it("una subida entera en el demonio y el navegador se va: no se corta, y la línea dice lo que contestó", async () => {
    const crudo =
      `POST /_/kb/${KB}/blobs HTTP/1.1\r\nHost: 127.0.0.1\r\nOrigin: ${ORIGEN}\r\nCookie: s=s1\r\n` +
      `X-Mae-Web: 1\r\nContent-Type: application/pdf\r\nContent-Digest: ${DIGEST}\r\n` +
      `Content-Length: ${String(PDF.length)}\r\n\r\n`;
    const c = await enTuberia(crudo + PDF.toString("latin1"));
    await hastaRetenidas(1);
    await hastaPedidoCompleto();
    await c.cortar();
    retenidas[0]
      ?.writeHead(BLOB_RESPUESTA.status, { "Content-Type": "application/json" })
      .end(JSON.stringify(BLOB_RESPUESTA.body));
    await hastaLineas(1);
    expect(actos().map((l) => [l["acto"], l["resultado"], l["estado"], l["demonio"]])).toEqual([
      ["subir_pdf", "ok", null, "contesto"],
    ]);
    expect(pedidos.at(-1)?.completo).toBe(true);
  });

  it("dos descargas en tubería y la conexión cortada: las dos van al registro", async () => {
    const huella = createHash("sha256").update(PDF).digest("hex");
    const bajar =
      `GET /_/kb/${KB}/blobs/${huella} HTTP/1.1\r\nHost: 127.0.0.1\r\nCookie: s=s1\r\n` +
      `X-Mae-Web: 1\r\n\r\n`;
    const c = await enTuberia(bajar + bajar);
    await hastaRetenidas(2);
    await c.cortar();
    await hastaLineas(2);
    expect(lineas.map((l) => [l["evento"], l["pagina"], l["resultado"], l["estado"]])).toEqual([
      ["lectura", "adjunto", "error", null],
      ["lectura", "adjunto", "error", null],
    ]);
  });

  /** Cuando el último pedido al demonio ha llegado entero. */
  async function hastaPedidoCompleto(): Promise<void> {
    const p = pedidos.at(-1);
    if (p === undefined || p.completo) return;
    await new Promise<void>((ok) => {
      const mirar = () => {
        if (p.completo) ok();
        else setImmediate(mirar);
      };
      mirar();
    });
  }
});
