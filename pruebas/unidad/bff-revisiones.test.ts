// SPDX-License-Identifier: GPL-3.0-or-later
// La revisión de documentos a través del servidor
// (src/servicio/bff/pasarela-revisiones.ts), contra un demonio de prueba que contesta con los
// ejemplos de MAE (pruebas/datos/revisiones/) y apunta lo que le llega: qué se rechaza sin
// preguntarle (la lista de métodos, las guardas, los topes, Content-Digest), qué le llega (el token
// de la persona, el cuerpo vuelto a escribir, los bytes del PDF), qué vuelve al navegador (solo un
// objeto JSON, con su estado; sus negativas sin tocar) y qué va al registro de actividad (cada
// acto, con su resultado; nunca texto libre).
import { createHash } from "node:crypto";
import { createServer, request, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FuenteDeSesiones } from "../../src/servicio/bff/guardas.ts";
import { METODOS_REVISION, crearRevisiones } from "../../src/servicio/bff/pasarela-revisiones.ts";
import { crearRegistro, huellaSesion } from "../../src/servicio/bff/registro.ts";
import type { SesionViva } from "../../src/servicio/sesion/sesiones.ts";
import { ejemplosRpc, ficherosRevision, type Ejemplo } from "../comun/datos-revisiones.ts";

type Obj = Record<string, unknown>;

const ORIGEN = "https://editor.example";
const KB = "0b8c5d0e-3f4a-4c61-9d2e-5a7b8c9d0e1f";
const EMISOR = "https://idp.example/o/mae-web/";

const EJEMPLOS = ejemplosRpc();
const NUESTROS = EJEMPLOS.filter((e) => METODOS_REVISION.has(e.method));
const LECTURAS = new Set([
  "kb/review.status",
  "kb/review.pending",
  "kb/review.in_force",
  "kb/review.events",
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
let bff: Server;
let puertoBff = 0;
let lineas: Obj[];
let esperando: { n: number; ok: () => void }[];

const sesiones: FuenteDeSesiones = {
  de(id: string | null): SesionViva | null {
    const v = id === null ? undefined : vivas.get(id);
    if (v === undefined) return null;
    return {
      quien: { sub: v.sub, grupos: [], ...(v.usuario === undefined ? {} : { usuario: v.usuario }) },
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

  it("un cuerpo de hasta 64 KiB pasa; de más, 413", async () => {
    const relleno = (n: number) => {
      const base = JSON.stringify({ ...ESTADO.request, params: { kb_id: KB, x: "" } });
      return JSON.stringify({
        ...ESTADO.request,
        params: { kb_id: KB, x: "a".repeat(n - Buffer.byteLength(base)) },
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
  "performer_not_satisfied",
  "mfa_required",
  "reauthentication_required",
];
const NO_EXISTE = ["unknown_request", "unknown_revision", "node_not_in_kb", "blob_missing"];
const resultadoEsperado = (kind: string) =>
  DENEGADO.includes(kind) ? "denegado" : NO_EXISTE.includes(kind) ? "no_existe" : "error";

/** El objeto de un acto: revision_id, request_id o node_id, por ese orden. */
function objetoEsperado(e: Ejemplo): unknown {
  const p = e.request["params"] as Obj;
  const res = e.response["result"] as Obj | undefined;
  return p["revision_id"] ?? p["request_id"] ?? p["node_id"] ?? res?.["request_id"] ?? null;
}

describe("el registro de actividad", () => {
  for (const e of NUESTROS.filter((x) => !LECTURAS.has(x.method)))
    it(`${e.fichero}: ${e.nombre}: una línea «acto»`, async () => {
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
    const llego = new Promise<void>((ok) => {
      demonio.once("request", () => {
        ok();
      });
    });
    q.end(JSON.stringify(APROBAR.request));
    await llego;
    q.destroy();
    await hastaLineas(1);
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
    const llego = new Promise<void>((ok) => {
      demonio.once("request", () => {
        ok();
      });
    });
    q.end(JSON.stringify(APROBAR.request));
    await llego;
    q.destroy();
    await hastaLineas(1);
    vivas.set("s1", { sub: "persona-1", token: null });
    await revisar(APROBAR.request);
    await hastaLineas(2);
    expect(actos().map((l) => [l["estado"], l["demonio"], l["sesion_demonio"]])).toEqual([
      [null, "sin_respuesta", null],
      [401, null, null],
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
      ]),
    ).toEqual([
      ["subir_pdf", KB, hex, "ok", 200, null],
      ["subir_pdf", KB, hex, "error", 400, null],
      ["subir_pdf", KB, hex, "denegado", 403, null],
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
      ["persona-1", true, "error", 400],
      ["persona-1", false, "error", 413],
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
          const params = {
            ...(e.request["params"] as Obj),
            reason: libre,
            comment: libre,
            set_name: libre,
            effective_at: libre,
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
          expect(lineas[0]?.["resultado"]).toBe(bien ? "ok" : "error");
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
