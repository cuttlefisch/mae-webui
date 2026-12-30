// SPDX-License-Identifier: GPL-3.0-or-later
// El cliente de la revisión de documentos
// (src/editor/revisiones.ts) contra cada ejemplo de MAE (pruebas/datos/revisiones/): cada petición
// se construye igual, cada respuesta se lee igual, cada negativa sale con su kind y sus datos, y
// una respuesta a la que le falta un campo o lo trae con otro tipo no se lee (los que sobran, sí).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  NO_ROUTE,
  ErrorRevision,
  FormaInvalida,
  METODOS_REVISION,
  RUTA_CONSULTA_REVISION,
  RUTA_REVISION_SERVIDOR,
  TIPOS_ERROR,
  TIPO_DESCONOCIDO,
  condicionDe,
  condicionDelDocumento,
  contentDigest,
  errorDe,
  leerConsultaRevision,
  leerRespuesta,
  leerSubida,
  llamarConsultaRevision,
  llamarRevision,
  peticionRevision,
  SIN_KB,
  rutaBlobs,
  subirPdf,
  type EstadoDocumento,
  type MetodoRevision,
  type ParametrosRevision,
  type Pedir,
} from "../../src/editor/revisiones.ts";
import {
  ACTOS,
  ACTOS_CONTROLADOS,
  LECTURAS,
  METODOS_REVISION as DEL_SERVIDOR,
  SIN_KB as SIN_KB_SERVIDOR,
} from "../../src/servicio/bff/pasarela-revisiones.ts";
import { ejemplosRpc, ficherosRevision, tiposDeLosEjemplos } from "../comun/datos-revisiones.ts";

type Obj = Record<string, unknown>;

const esMetodo = (m: string): m is MetodoRevision =>
  (METODOS_REVISION as readonly string[]).includes(m);
const EJEMPLOS = ejemplosRpc();
const NUESTROS = EJEMPLOS.filter((e) => esMetodo(e.method));
const BIEN = NUESTROS.filter((e) => "result" in e.response);
const NEGATIVAS = NUESTROS.filter((e) => "error" in e.response);
const ficheros = ficherosRevision();

/** Lo que lanza `f` (o null si no lanza). */
function lanza(f: () => unknown): unknown {
  try {
    f();
  } catch (e) {
    return e;
  }
  return null;
}

describe("los métodos", () => {
  it("son los 18 del contrato, los mismos que deja pasar el servidor", () => {
    expect([...METODOS_REVISION].sort()).toEqual([...DEL_SERVIDOR].sort());
    expect(METODOS_REVISION).toHaveLength(18);
  });

  it("sin kb_id, solo kb/review.my_pending: una lectura, en el editor y en el servidor", () => {
    expect([...SIN_KB]).toEqual(["kb/review.my_pending"]);
    expect([...SIN_KB_SERVIDOR]).toEqual([...SIN_KB]);
    for (const m of SIN_KB) {
      expect(LECTURAS.has(m), m).toBe(true);
      expect(ACTOS.has(m), m).toBe(false);
    }
  });

  it("los controlados (segundo factor) son los tres de MAE que pasan, y todos son actos", () => {
    expect([...ACTOS_CONTROLADOS].sort()).toEqual([
      "kb/review.approve",
      "kb/review.attach_signed_pdf",
      "kb/review.enter_into_force",
    ]);
    for (const m of ACTOS_CONTROLADOS) {
      expect(ACTOS.has(m), m).toBe(true);
      expect(LECTURAS.has(m), m).toBe(false);
    }
  });

  it("los ejemplos traen cada método (y los de fuera de la lista no son de la lista)", () => {
    expect(new Set(NUESTROS.map((e) => e.method))).toEqual(new Set(METODOS_REVISION));
    const fuera = new Set(EJEMPLOS.filter((e) => !esMetodo(e.method)).map((e) => e.method));
    expect(fuera).toEqual(
      new Set([
        "kb/review.attach_controlled_copy",
        "kb/review.delete_attachment",
        // query_published.json: la vista publicada de los dos (MAE PR-5).
        "kb/query.get, kb/query.list",
        // La lectura de una revisión: va por /_/kb/query (llamarConsultaRevision), no por aquí.
        "kb/query.get",
        // La búsqueda (también en la vista publicada): va por la sesión (buscar.ts), no por aquí.
        "kb/query.search",
        // Un documento por su código (MAE v0.14.279): el editor todavía no lo pide.
        "kb/review.by_code",
      ]),
    );
  });
});

describe("las peticiones", () => {
  /** Las de los ejemplos que el editor no manda: les falta lo que el método exige. */
  const INCOMPLETAS = new Set([
    "request.json: no reason given",
    // limit cuenta solicitudes, desde 1: el editor no pide 0.
    "my_pending.json: a limit below 1",
  ]);
  for (const e of NUESTROS)
    it(`${e.fichero}: ${e.nombre}`, () => {
      const params = e.request["params"] as ParametrosRevision[MetodoRevision];
      const id = e.request["id"] as number;
      const hacer = () => peticionRevision(e.method as MetodoRevision, params, id);
      if (INCOMPLETAS.has(`${e.fichero}: ${e.nombre}`)) expect(hacer).toThrow(TypeError);
      else expect(hacer()).toEqual(e.request);
    });

  it("kb/review.my_pending: sin kb_id; solo limit (desde 1) y cursor (no vacío)", () => {
    const pedir = (p: unknown) => () =>
      peticionRevision("kb/review.my_pending", p as ParametrosRevision["kb/review.my_pending"]);
    expect(pedir({})()).toEqual({
      jsonrpc: "2.0",
      id: 1,
      method: "kb/review.my_pending",
      params: {},
    });
    expect(pedir({ limit: 1, cursor: "c" })().params).toEqual({ limit: 1, cursor: "c" });
    for (const malo of [
      { kb_id: "k" },
      { principal: "p" },
      { limit: 0 },
      { limit: 2.5 },
      { cursor: "" },
    ])
      expect(pedir(malo), JSON.stringify(malo)).toThrow(TypeError);
  });

  it("sin kb_id, o con uno que no vale, no se construye", () => {
    expect(() => peticionRevision("kb/review.status", { kb_id: "", node_id: "n" })).toThrow(
      TypeError,
    );
    expect(() => peticionRevision("kb/review.status", { kb_id: "A/B", node_id: "n" })).toThrow(
      TypeError,
    );
    expect(() => peticionRevision("kb/review.pending", {} as never)).toThrow(TypeError);
    expect(() =>
      peticionRevision("kb/review.request", { kb_id: "k", nodes: [], reason: "r" }),
    ).toThrow(TypeError);
    expect(() =>
      peticionRevision("kb/review.reject", {
        kb_id: "k",
        request_id: "rq",
        revision_id: "rv",
        reason: "",
      }),
    ).toThrow(TypeError);
  });
});

describe("las respuestas de cada ejemplo", () => {
  for (const e of BIEN)
    it(`${e.fichero}: ${e.nombre}`, () => {
      expect(leerRespuesta(e.method as MetodoRevision, e.response)).toEqual(e.response["result"]);
    });

  for (const e of NEGATIVAS)
    it(`${e.fichero}: ${e.nombre} → su kind, su código y sus datos`, () => {
      const err = lanza(() => leerRespuesta(e.method as MetodoRevision, e.response));
      const fuente = e.response["error"] as Obj;
      const datos = fuente["data"] as Obj;
      expect(err).toBeInstanceOf(ErrorRevision);
      const r = err as ErrorRevision;
      expect(r.kind).toBe(datos["kind"]);
      expect(r.codigo).toBe(fuente["code"]);
      expect(r.datos).toEqual(datos);
      // El mensaje no lleva el texto del demonio.
      expect(r.message).toBe(`${e.method}: ${String(datos["kind"])}`);
      expect(r.message).not.toContain(String(fuente["message"]));
    });

  it("signed_pdf_required y set_incomplete dicen qué falta; mfa_required y reauthentication_required piden un segundo factor", () => {
    const de = (kind: string) =>
      NEGATIVAS.map((e) => lanza(() => leerRespuesta(e.method as MetodoRevision, e.response)))
        .filter((x): x is ErrorRevision => x instanceof ErrorRevision)
        .find((x) => x.kind === kind);
    expect(de("signed_pdf_required")?.faltan).toEqual(["rv-01a7c2-3"]);
    expect(de("set_incomplete")?.faltan).toEqual(["rv-01a7c2-2"]);
    expect(de("mfa_required")?.pideSegundoFactor).toBe(true);
    expect(de("mfa_required")?.datos["accepted_amr"]).toEqual(["mfa"]);
    expect(de("reauthentication_required")?.pideSegundoFactor).toBe(true);
    expect(de("not_approver")?.pideSegundoFactor).toBe(false);
    expect(de("not_approver")?.faltan).toBeNull();
  });

  it("las negativas de los métodos de fuera de la lista y de otras superficies también se leen", () => {
    const otras = [
      ...EJEMPLOS.filter((e) => !esMetodo(e.method)).map((e) => e.response),
      ...((ficheros.get("other_surface_refusals.json")?.["refusals"] ?? []) as Obj[]).map(
        (e) => e["response"] as Obj,
      ),
    ];
    expect(otras.length).toBeGreaterThan(0);
    for (const r of otras) {
      const fuente = r["error"] as Obj;
      if (!("error" in r)) continue;
      const err = errorDe("x", fuente);
      expect(err.kind).toBe((fuente["data"] as Obj)["kind"]);
      expect(err.datos).toEqual(fuente["data"]);
    }
  });

  it("una negativa sin data.kind (o con texto por kind): desconocido, sin el texto", () => {
    for (const error of [
      { code: -32700, message: "parse error" },
      { code: -32603, message: "x", data: { kind: "No es un kind" } },
      "no es un objeto",
    ]) {
      const err = lanza(() =>
        leerRespuesta("kb/review.status", { jsonrpc: "2.0", id: 1, error }),
      ) as ErrorRevision;
      expect(err).toBeInstanceOf(ErrorRevision);
      expect(err.kind).toBe(TIPO_DESCONOCIDO);
      expect(err.message).toBe(`kb/review.status: ${TIPO_DESCONOCIDO}`);
    }
  });

  it("sin jsonrpc 2.0, o sin result ni error: FormaInvalida", () => {
    const ok = BIEN.find((e) => e.method === "kb/review.act");
    expect(ok).toBeDefined();
    const sin: Obj = { ...ok?.response };
    delete sin["jsonrpc"];
    expect(lanza(() => leerRespuesta("kb/review.act", sin))).toBeInstanceOf(FormaInvalida);
    expect(lanza(() => leerRespuesta("kb/review.act", { jsonrpc: "2.0", id: 1 }))).toBeInstanceOf(
      FormaInvalida,
    );
    expect(lanza(() => leerRespuesta("kb/review.act", [ok?.response]))).toBeInstanceOf(
      FormaInvalida,
    );
  });
});

describe("todas las negativas", () => {
  it("las 41 de ADR-113 E11 más unknown_code, published_view_only y kb_read_only, y cada una sale en algún ejemplo", () => {
    expect(TIPOS_ERROR.size).toBe(44);
    // classification_missing (MAE #1325) aún no está en los ejemplos copiados: llega al mover la
    // fijación.
    expect(new Set([...tiposDeLosEjemplos(), "classification_missing"])).toEqual(
      new Set(TIPOS_ERROR),
    );
  });
});

/** Cada ruta (lista de claves e índices) a un valor dentro de `v`. */
function rutas(v: unknown, antes: (string | number)[] = []): (string | number)[][] {
  const r: (string | number)[][] = [];
  if (Array.isArray(v))
    v.forEach((x, i) => {
      r.push([...antes, i], ...rutas(x, [...antes, i]));
    });
  else if (typeof v === "object" && v !== null)
    for (const [k, x] of Object.entries(v)) r.push([...antes, k], ...rutas(x, [...antes, k]));
  return r;
}
/** `v` con lo de `ruta` cambiado por `f` (o quitado, si f devuelve QUITAR). */
const QUITAR = Symbol("quitar");
function cambiar(v: unknown, ruta: (string | number)[], f: (x: unknown) => unknown): unknown {
  const copia = structuredClone(v);
  let p = copia as Record<string | number, unknown>;
  for (const k of ruta.slice(0, -1)) p = p[k] as Record<string | number, unknown>;
  const ultima = ruta[ruta.length - 1] ?? "";
  const nuevo = f(p[ultima]);
  if (nuevo === QUITAR) {
    if (Array.isArray(p)) p.splice(Number(ultima), 1);
    else Reflect.deleteProperty(p, ultima);
  } else p[ultima] = nuevo;
  return copia;
}
/** Un valor de otro tipo que ninguno de los campos admite en lugar de `x`. */
function otroTipo(x: unknown): unknown {
  if (x === null) return true;
  if (typeof x === "string") return 42;
  return "x";
}
/**
 * Los campos que pueden faltar: el revision_id de una espera solo lo trae kb/review.pending; el draft
 * de kb/review.status, MAE no lo da a quien solo lee la versión publicada (ADR-113 enmienda 5); quién
 * pidió una revisión, MAE 0.14.260 no lo dice (requested_by.label siempre nulo; abajo). En la política,
 * draft_readers y group_labels no los manda un demonio de antes de la enmienda 6 de ADR-113
 * (0.14.260); la etiqueta de una entrada falta si el demonio no tiene ninguna, y una entrada
 * es un grupo o un miembro (sin el uno, el otro: entradaPolitica exige uno de los dos).
 */
const PUEDE_FALTAR = [
  /\.waiting_for\.\d+\.revision_id$/,
  /^draft$/,
  /^requests\.\d+\.requested_by\.(label|group|member)$/,
  /^policy\.(draft_readers|group_labels)$/,
  // forbid_self_approval (MAE #1318, desde 0.14.338): un demonio de antes no lo manda.
  /^policy\.forbid_self_approval$/,
  // MAE #1325, desde 0.14.341: la clasificación (ADR-113 enmienda 7).
  /^policy\.(classification_key|classification_required|classification_lowering_acts|vocabulary_node)$/,
  /^policy\.(reviewers|approvers|draft_readers)\.\d+\.(label|group|member)$/,
  // Un mapa (grupo → nombre): sin una entrada, es otro mapa, no otra forma.
  /^policy\.group_labels\..+$/,
  // kb/review.my_pending: las cuentas por motivo son un mapa sin los motivos que no tienen ninguna.
  /^totals\.blocked_by_reason\..+$/,
];
/** Los objetos que son mapas, no registros: una clave de más es una entrada más, no algo que sobra. */
const MAPAS = [/^policy\.group_labels$/, /^totals\.blocked_by_reason$/];

describe("lo estricto", () => {
  for (const e of BIEN)
    it(`${e.fichero}: ${e.nombre}: sin un campo, o con otro tipo, no se lee`, () => {
      const metodo = e.method as MetodoRevision;
      const resultado = e.response["result"];
      for (const ruta of rutas(resultado)) {
        const texto = ruta.join(".");
        const leer = (r: unknown) => () => leerRespuesta(metodo, { ...e.response, result: r });
        // Quitar un elemento de una lista no cambia su forma.
        if (typeof ruta[ruta.length - 1] !== "number" && !PUEDE_FALTAR.some((p) => p.test(texto)))
          expect(
            lanza(leer(cambiar(resultado, ruta, () => QUITAR))),
            `sin ${texto}`,
          ).toBeInstanceOf(FormaInvalida);
        expect(
          lanza(leer(cambiar(resultado, ruta, otroTipo))),
          `${texto} de otro tipo`,
        ).toBeInstanceOf(FormaInvalida);
      }
    });

  it("lo que sobra se ignora, en cualquier objeto de la respuesta", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...BIEN),
        fc.nat(),
        fc.string({ minLength: 1 }).filter((k) => k !== "__proto__"),
        fc.jsonValue(),
        (e, n, clave, valor) => {
          const resultado = e.response["result"];
          const objetos = [[], ...rutas(resultado)].filter((r) => {
            let v: unknown = resultado;
            for (const k of r) v = (v as Record<string | number, unknown>)[k];
            return (
              typeof v === "object" &&
              v !== null &&
              !Array.isArray(v) &&
              !(clave in v) &&
              !MAPAS.some((m) => m.test(r.join(".")))
            );
          });
          fc.pre(objetos.length > 0);
          const ruta = objetos[n % objetos.length] ?? [];
          let con: unknown = structuredClone(resultado);
          if (ruta.length === 0) (con as Obj)[clave] = valor;
          else con = cambiar(resultado, ruta, (x) => ({ ...(x as Obj), [clave]: valor }));
          const leido = leerRespuesta(e.method as MetodoRevision, { ...e.response, result: con });
          expect(leido).toEqual(resultado);
        },
      ),
    );
  });

  it("horas, huellas y estados con su forma", () => {
    const act = BIEN.find((e) => e.method === "kb/review.act");
    const req = BIEN.find((e) => e.method === "kb/review.request");
    const ap = BIEN.find((e) => e.method === "kb/review.approve");
    const con = (e: typeof act, f: (r: Obj) => void) => {
      const r = structuredClone(e?.response["result"]) as Obj;
      f(r);
      return { ...e?.response, result: r };
    };
    for (const at of ["2000-01-03T09:20:00Z", "2000-01-03 09:20:00.000Z", "ayer"])
      expect(
        lanza(() =>
          leerRespuesta(
            "kb/review.act",
            con(act, (r) => (r["at"] = at)),
          ),
        ),
      ).toBeInstanceOf(FormaInvalida);
    expect(
      lanza(() =>
        leerRespuesta(
          "kb/review.request",
          con(req, (r) => {
            (r["revisions"] as Obj[])[0] = {
              ...(r["revisions"] as Obj[])[0],
              source_sha256: "ABCD".repeat(16),
            };
          }),
        ),
      ),
    ).toBeInstanceOf(FormaInvalida);
    expect(
      lanza(() =>
        leerRespuesta(
          "kb/review.approve",
          con(ap, (r) => (r["revision_state"] = "historical")),
        ),
      ),
    ).toBeInstanceOf(FormaInvalida);
    expect(
      lanza(() =>
        leerRespuesta(
          "kb/review.request",
          con(req, (r) => (r["state"] = "approved")),
        ),
      ),
    ).toBeInstanceOf(FormaInvalida);
  });
});

describe("la subida de un PDF (POST /kb/<kb>/blobs)", () => {
  const blob = ficheros.get("blob_upload.json") as Obj;
  const peticion = blob["request"] as Obj;
  const respuesta = blob["response"] as Obj;

  it("la respuesta del ejemplo se lee; sus negativas, con su kind y sus datos (sin error_description)", () => {
    expect(leerSubida(respuesta["status"] as number, respuesta["body"])).toEqual(respuesta["body"]);
    for (const n of blob["refusals"] as Obj[]) {
      const r = n["response"] as Obj;
      const cuerpo = r["body"] as Obj;
      const err = lanza(() => leerSubida(r["status"] as number, cuerpo)) as ErrorRevision;
      expect(err).toBeInstanceOf(ErrorRevision);
      expect(err.kind).toBe(cuerpo["kind"]);
      expect(err.estado).toBe(r["status"]);
      const datos: Obj = { ...cuerpo };
      delete datos["error_description"];
      expect(err.datos).toEqual(datos);
      expect(err.message).not.toContain(String(cuerpo["error_description"]));
    }
    expect((lanza(() => leerSubida(502, undefined)) as ErrorRevision).kind).toBe("http_502");
    expect(lanza(() => leerSubida(200, { sha256: "x", size: 1, media_type: "a" }))).toBeInstanceOf(
      FormaInvalida,
    );
  });

  it("subirPdf: por el servidor, con su Content-Digest (el del ejemplo), sin token", async () => {
    const bytes = new TextEncoder().encode(peticion["body_utf8"] as string);
    const cabeceras = peticion["headers"] as Record<string, string>;
    expect(await contentDigest(bytes)).toBe(cabeceras["Content-Digest"]);
    const vistas: [string, RequestInit][] = [];
    const pedir: Pedir = (u, i) => {
      vistas.push([u, i]);
      return Promise.resolve(Response.json(respuesta["body"], { status: 200 }));
    };
    const kb = "0b8c5d0e-3f4a-4c61-9d2e-5a7b8c9d0e1f";
    expect(await subirPdf(kb, bytes, pedir)).toEqual(respuesta["body"]);
    const [url, init] = vistas[0] ?? ["", {}];
    expect(url).toBe(rutaBlobs(kb));
    expect(url).toBe(`/_/kb/${kb}/blobs`);
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({
      "X-Mae-Web": "1",
      "Content-Type": "application/pdf",
      "Content-Digest": cabeceras["Content-Digest"],
    });
    expect(init.credentials).toBe("same-origin");
    await expect(subirPdf("A/B", bytes, pedir)).rejects.toThrow(TypeError);
  });

  it("subirPdf a una KB de solo lectura: la negativa de MAE (upload_read_only.json, v0.14.299), kb_read_only con su 403, para quien edita y para quien aprueba", async () => {
    const f = JSON.parse(
      readFileSync(
        join(import.meta.dirname, "..", "datos", "kb-writers", "upload_read_only.json"),
        "utf8",
      ),
    ) as Record<string, unknown>;
    const estado = f["status"] as number;
    expect(estado).toBe(403);
    const bytes = new TextEncoder().encode("%PDF-1.4\n");
    for (const quien of ["editor_upload", "approver_upload"]) {
      const pedir: Pedir = () => Promise.resolve(Response.json(f[quien], { status: estado }));
      const e = await subirPdf("kb", bytes, pedir).then(
        () => undefined,
        (x: unknown) => x,
      );
      expect(e, quien).toBeInstanceOf(ErrorRevision);
      expect((e as ErrorRevision).kind, quien).toBe("kb_read_only");
      expect((e as ErrorRevision).estado, quien).toBe(403);
    }
  });
});

describe("llamarRevision: por el servidor", () => {
  const ejemplo = (m: string, bien: boolean) =>
    (bien ? BIEN : NEGATIVAS).find((e) => e.method === m);

  it("a /_/kb/review, con la cabecera propia y sin token; el resultado, leído", async () => {
    const e = ejemplo("kb/review.status", true);
    const vistas: [string, RequestInit][] = [];
    const pedir: Pedir = (u, i) => {
      vistas.push([u, i]);
      return Promise.resolve(Response.json(e?.response));
    };
    const params = e?.request["params"] as ParametrosRevision["kb/review.status"];
    expect(await llamarRevision("kb/review.status", params, pedir)).toEqual(e?.response["result"]);
    const [url, init] = vistas[0] ?? ["", {}];
    expect(url).toBe(RUTA_REVISION_SERVIDOR);
    expect(init.headers).toEqual({ "X-Mae-Web": "1", "Content-Type": "application/json" });
    expect(JSON.parse(init.body as string)).toEqual({ ...e?.request, id: 1 });
  });

  it("mfa_required del demonio llega como tal (con su estado, sea cual sea)", async () => {
    const e = NEGATIVAS.find(
      (x) => (x.response["error"] as { data: Obj }).data["kind"] === "mfa_required",
    );
    for (const estado of [200, 403]) {
      const pedir: Pedir = () => Promise.resolve(Response.json(e?.response, { status: estado }));
      const err = await llamarRevision(
        "kb/review.approve",
        { kb_id: "k", revision_id: "r" },
        pedir,
      ).catch((x: unknown) => x);
      expect(err).toBeInstanceOf(ErrorRevision);
      expect((err as ErrorRevision).kind).toBe("mfa_required");
      expect((err as ErrorRevision).pideSegundoFactor).toBe(true);
    }
  });

  it("una negativa del servidor (sin cuerpo) o del escucha (con kind): http_<estado> o su kind", async () => {
    const casos: [Response, string][] = [
      [new Response(null, { status: 401 }), "http_401"],
      [new Response(null, { status: 403 }), "http_403"],
      [new Response("<html>", { status: 502 }), "http_502"],
      // Una 404 sin kind: la ruta no está (la página se sirve sin el servidor de mae-web, #13).
      [new Response(null, { status: 404 }), NO_ROUTE],
      [new Response("<html>", { status: 404 }), NO_ROUTE],
      // Con un kind, el suyo: la ruta está y algo dijo que no.
      [Response.json({ kind: "unknown_request" }, { status: 404 }), "unknown_request"],
      [
        Response.json({ error: "invalid_token", kind: "token_expired" }, { status: 401 }),
        "token_expired",
      ],
    ];
    for (const [r, kind] of casos) {
      const err = await llamarRevision("kb/review.pending", { kb_id: "k" }, () =>
        Promise.resolve(r),
      ).catch((x: unknown) => x);
      expect((err as ErrorRevision).kind).toBe(kind);
      expect((err as ErrorRevision).estado).toBe(r.status);
    }
  });
});

describe("la condición que se muestra", () => {
  it("cada estado, y la aprobada que espera su PDF firmado", () => {
    const casos: [Parameters<typeof condicionDe>[0], string][] = [
      [{ state: "in_review" }, "en_revision"],
      [
        { state: "approved", approval_record: "signed_pdf", signed_pdf_sha256: null },
        "aprobada_sin_pdf",
      ],
      [
        { state: "approved", approval_record: "signed_pdf", signed_pdf_sha256: "a".repeat(64) },
        "aprobada",
      ],
      [{ state: "approved", approval_record: "act", signed_pdf_sha256: null }, "aprobada"],
      [{ state: "in_force" }, "en_vigor"],
      [{ state: "superseded" }, "historica"],
      [{ state: "derogated" }, "derogada"],
      [{ state: "rejected" }, "rechazada"],
      [{ state: "withdrawn" }, "retirada"],
    ];
    for (const [r, c] of casos) expect(condicionDe(r), JSON.stringify(r)).toBe(c);
  });

  it("las revisiones del ejemplo de status", () => {
    const e = BIEN.find((x) => x.method === "kb/review.status");
    const estado = leerRespuesta("kb/review.status", e?.response);
    expect(estado.revisions.map(condicionDe)).toEqual(["en_vigor", "en_revision"]);
    // La copia de trabajo es la versión de la revisión en curso.
    expect(condicionDelDocumento(estado)).toBe("en_revision");
  });

  it("el documento: borrador si cambió o no tiene revisiones; si no, su revisión más reciente", () => {
    const e = BIEN.find((x) => x.method === "kb/review.status");
    const estado = leerRespuesta("kb/review.status", e?.response);
    const con = (c: Partial<EstadoDocumento>): EstadoDocumento => ({ ...estado, ...c });
    expect(condicionDelDocumento(con({ draft: true }))).toBe("borrador");
    expect(condicionDelDocumento(con({ revisions: [] }))).toBe("borrador");
    expect(condicionDelDocumento(con({ working_version: "otra" }))).toBe("borrador");
    const vieja = estado.revisions[0];
    if (vieja === undefined) throw new Error("sin revisiones");
    expect(condicionDelDocumento(con({ working_version: vieja.version }))).toBe("en_vigor");
    // Dos con la misma versión (una rechazada y otra pedida después): la más reciente.
    const rechazada = {
      ...vieja,
      state: "rejected" as const,
      created_at: "2000-01-01T00:00:00.000Z",
    };
    const nueva = { ...vieja, state: "in_review" as const, created_at: "2000-02-01T00:00:00.000Z" };
    expect(
      condicionDelDocumento(con({ working_version: vieja.version, revisions: [nueva, rechazada] })),
    ).toBe("en_revision");
    expect(
      condicionDelDocumento(con({ working_version: vieja.version, revisions: [rechazada, nueva] })),
    ).toBe("en_revision");
  });
});

/**
 * La política del ejemplo de MAE 864f6f48 (#1325), docs/verification/fixtures/review-api/policy.json,
 * «an approver who is not the owner reads it», tal cual. Aquí hasta que se muevan los ejemplos
 * copiados.
 */
const POLITICA_CON_CLASIFICACION = `{
  "kb_id": "0b8c5d0e-3f4a-4c61-9d2e-5a7b8c9d0e1f",
  "owner_kind": "person",
  "policy": {
    "review_enabled": true,
    "in_force_on_approval": false,
    "required_acts": ["reviewed", "approved"],
    "reviewers": [{ "group": null, "label": "Quality reviewers" }],
    "approvers": [{ "group": null, "label": "Quality approvers" }],
    "draft_readers": [{ "member": null, "label": "Usuario 1 Reader" }],
    "approval_requires_mfa": true,
    "forbid_self_approval": false,
    "approval_requires_rendered_pdf": false,
    "approval_record": "act",
    "reauth_max_age_secs": 300,
    "attachment_retention_days": null,
    "code_prefixes": ["PRO", "IT"],
    "classification_key": "classification",
    "classification_required": false,
    "classification_lowering_acts": ["reviewed"],
    "vocabulary_node": "5e2a7c1d-8b3f-4d6a-9c0e-1f2a3b4c5d6e"
  },
  "you": { "owner": false, "may_set_policy": false, "capacities": ["approver"] }
}`;

describe("la política con clasificación (MAE #1325)", () => {
  const leer = (cambio: Obj) => {
    const r = JSON.parse(POLITICA_CON_CLASIFICACION) as { policy: Obj };
    Object.assign(r.policy, cambio);
    return leerRespuesta("kb/review.policy", { jsonrpc: "2.0", id: 91, result: r }).policy;
  };

  it("se lee, con sus cuatro campos", () => {
    expect(leer({})).toMatchObject({
      classification_key: "classification",
      classification_required: false,
      classification_lowering_acts: ["reviewed"],
      vocabulary_node: "5e2a7c1d-8b3f-4d6a-9c0e-1f2a3b4c5d6e",
    });
  });

  it("apagada: la propiedad y el vocabulario, nulos", () => {
    expect(leer({ classification_key: null, vocabulary_node: null })).toMatchObject({
      classification_key: null,
      vocabulary_node: null,
    });
  });

  it("con otro tipo, no se lee", () => {
    for (const k of [
      "classification_key",
      "classification_required",
      "classification_lowering_acts",
      "vocabulary_node",
    ])
      expect(
        lanza(() => leer({ [k]: 42 })),
        k,
      ).toBeInstanceOf(FormaInvalida);
  });

  it("sin ellos (un demonio de antes), se lee y no aparecen", () => {
    const ejemplo = BIEN.find((e) => e.method === "kb/review.policy");
    if (ejemplo === undefined) throw new Error("falta el ejemplo de kb/review.policy");
    // El ejemplo de MAE los trae desde 0.14.343: se quitan, como no los mandaría 0.14.340.
    const respuesta = structuredClone(ejemplo.response) as { result: { policy: Obj } };
    const deClasificacion = (k: string) => /classification|vocabulary/.test(k);
    const politica = respuesta.result.policy;
    expect(Object.keys(politica).filter(deClasificacion)).toHaveLength(4);
    respuesta.result.policy = Object.fromEntries(
      Object.entries(politica).filter(([k]) => !deClasificacion(k)),
    );
    const p = leerRespuesta("kb/review.policy", respuesta).policy;
    expect(Object.keys(p).filter((k) => /classification|vocabulary/.test(k))).toEqual([]);
  });
});

describe("la lectura de una revisión (kb/query.get con revision)", () => {
  const CONSULTAS = EJEMPLOS.filter((e) => e.method === "kb/query.get");
  const LEIDAS = CONSULTAS.filter((e) => "result" in e.response);
  /** Los campos de la revisión que se leen; el resto (approved_at, in_force_at…) se ignora. */
  const CAMPOS = [
    "revision_id",
    "doc_code",
    "rev",
    "state",
    "approval_record",
    "acts",
    "attachments",
  ];
  const revisionDe = (e: (typeof CONSULTAS)[number]): Obj =>
    (e.response["result"] as Obj)["revision"] as Obj;
  const soloCampos = (r: Obj): Obj => Object.fromEntries(CAMPOS.map((k) => [k, r[k]]));

  it("el ejemplo de MAE trae dos lecturas y una negativa", () => {
    expect(LEIDAS).toHaveLength(2);
    expect(CONSULTAS.filter((e) => "error" in e.response)).toHaveLength(1);
  });

  for (const e of LEIDAS)
    it(`${e.nombre}: se lee entera (sus actos y sus adjuntos, anulados incluidos)`, () => {
      expect(leerConsultaRevision(e.response)).toEqual(soloCampos(revisionDe(e)));
    });

  it("su negativa, con su kind y sin el texto del demonio", () => {
    const n = CONSULTAS.find((e) => "error" in e.response);
    const err = lanza(() => leerConsultaRevision(n?.response)) as ErrorRevision;
    expect(err).toBeInstanceOf(ErrorRevision);
    expect(err.kind).toBe("unknown_revision");
    expect(err.message).toBe("kb/query.get: unknown_revision");
  });

  for (const e of LEIDAS)
    it(`${e.nombre}: sin un campo de la revisión, o con otro tipo, no se lee`, () => {
      const resultado = e.response["result"];
      const leer = (r: unknown) => () => leerConsultaRevision({ ...e.response, result: r });
      const leidas = rutas(resultado).filter(
        (r) => r[0] === "revision" && r.length > 1 && CAMPOS.includes(String(r[1])),
      );
      expect(leidas.length).toBeGreaterThan(20);
      for (const ruta of leidas) {
        const texto = ruta.join(".");
        if (typeof ruta[ruta.length - 1] !== "number")
          expect(
            lanza(leer(cambiar(resultado, ruta, () => QUITAR))),
            `sin ${texto}`,
          ).toBeInstanceOf(FormaInvalida);
        expect(
          lanza(leer(cambiar(resultado, ruta, otroTipo))),
          `${texto} de otro tipo`,
        ).toBeInstanceOf(FormaInvalida);
      }
      for (const r of [["revision"]])
        expect(lanza(leer(cambiar(resultado, r, () => QUITAR)))).toBeInstanceOf(FormaInvalida);
      expect(lanza(leer([resultado]))).toBeInstanceOf(FormaInvalida);
      expect(lanza(() => leerConsultaRevision({ jsonrpc: "2.0", id: 1 }))).toBeInstanceOf(
        FormaInvalida,
      );
      expect(lanza(() => leerConsultaRevision({ ...e.response, jsonrpc: "1.0" }))).toBeInstanceOf(
        FormaInvalida,
      );
    });

  it("lo que sobra se ignora, en cualquier objeto (y los campos de la revisión que no se leen)", () => {
    for (const e of LEIDAS) {
      const resultado = e.response["result"];
      const esperado = soloCampos(revisionDe(e));
      for (const ruta of [[], ...rutas(resultado)]) {
        let v: unknown = resultado;
        for (const k of ruta) v = (v as Record<string | number, unknown>)[k];
        if (typeof v !== "object" || v === null || Array.isArray(v)) continue;
        const con =
          ruta.length === 0
            ? { ...(resultado as Obj), otro: 1 }
            : cambiar(resultado, ruta, (x) => ({ ...(x as Obj), otro: [1] }));
        expect(leerConsultaRevision({ ...e.response, result: con }), ruta.join(".")).toEqual(
          esperado,
        );
      }
      for (const k of ["approved_at", "in_force_at", "superseded_at"])
        expect(
          leerConsultaRevision({
            ...e.response,
            result: cambiar(resultado, ["revision", k], () => QUITAR),
          }),
        ).toEqual(esperado);
    }
  });

  it("huellas, horas, tipos y estados con su forma", () => {
    const e = LEIDAS[0];
    const resultado = e?.response["result"];
    const leer = (ruta: (string | number)[], valor: unknown) => () =>
      leerConsultaRevision({ ...e?.response, result: cambiar(resultado, ruta, () => valor) });
    const malos: [(string | number)[], unknown][] = [
      [["revision", "attachments", 0, "sha256"], "C3A1".repeat(16)],
      [["revision", "attachments", 0, "sha256"], "c3a1"],
      [["revision", "attachments", 0, "kind"], "Rendered PDF"],
      [["revision", "attachments", 0, "size"], -1],
      [["revision", "attachments", 0, "size"], 1.5],
      [["revision", "attachments", 0, "annulled", "at"], "2000-01-05T10:20:00Z"],
      [["revision", "acts", 0, "at"], "ayer"],
      [["revision", "state"], "historical"],
      [["revision", "approval_record"], "pdf"],
      [["revision", "revision_id"], ""],
    ];
    for (const [ruta, valor] of malos)
      expect(lanza(leer(ruta, valor)), ruta.join(".")).toBeInstanceOf(FormaInvalida);
    // doc_code y rev pueden ser null (una revisión aún sin código o sin aprobar).
    const r = leerConsultaRevision({
      ...e?.response,
      result: cambiar(
        cambiar(resultado, ["revision", "doc_code"], () => null),
        ["revision", "rev"],
        () => null,
      ),
    });
    expect([r.doc_code, r.rev]).toEqual([null, null]);
  });

  it("llamarConsultaRevision: a /_/kb/query, con la cabecera propia y sin token; la revisión, leída", async () => {
    const e = LEIDAS[0];
    const p = e?.request["params"] as { kb_id: string; node_id: string; revision: string };
    const vistas: [string, RequestInit][] = [];
    const pedir: Pedir = (u, i) => {
      vistas.push([u, i]);
      return Promise.resolve(Response.json(e?.response));
    };
    expect(await llamarConsultaRevision(p.kb_id, p.node_id, p.revision, pedir)).toEqual(
      soloCampos(revisionDe(e as (typeof CONSULTAS)[number])),
    );
    const [url, init] = vistas[0] ?? ["", {}];
    expect(url).toBe(RUTA_CONSULTA_REVISION);
    expect(url).toBe("/_/kb/query");
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({ "X-Mae-Web": "1", "Content-Type": "application/json" });
    expect(init.credentials).toBe("same-origin");
    expect(JSON.parse(init.body as string)).toEqual({ ...e?.request, id: 1 });
  });

  it("llamarConsultaRevision: otra revisión que la pedida no vale; las negativas, con su kind", async () => {
    const e = LEIDAS[0];
    const p = e?.request["params"] as { kb_id: string; node_id: string; revision: string };
    const con =
      (r: Response): Pedir =>
      () =>
        Promise.resolve(r);
    const otra = await llamarConsultaRevision(
      p.kb_id,
      p.node_id,
      "rv-otra-1",
      con(Response.json(e?.response)),
    ).catch((x: unknown) => x);
    expect(otra).toBeInstanceOf(FormaInvalida);
    expect((otra as FormaInvalida).ruta).toBe("kb/query.get.result.revision.revision_id");

    const n = CONSULTAS.find((x) => "error" in x.response);
    const casos: [Response, string, number | null][] = [
      [Response.json(n?.response), "unknown_revision", null],
      [new Response(null, { status: 403 }), "http_403", 403],
      [new Response("<html>", { status: 502 }), "http_502", 502],
      [new Response(null, { status: 404 }), NO_ROUTE, 404],
    ];
    for (const [r, kind, estado] of casos) {
      const err = await llamarConsultaRevision(p.kb_id, p.node_id, p.revision, con(r)).catch(
        (x: unknown) => x,
      );
      expect(err).toBeInstanceOf(ErrorRevision);
      expect((err as ErrorRevision).kind).toBe(kind);
      expect((err as ErrorRevision).estado).toBe(estado);
    }
    const nunca: Pedir = () => Promise.reject(new Error("no se pide"));
    for (const [kb, nodo, rev] of [
      ["A/B", "n", "r"],
      ["kb", "", "r"],
      ["kb", "n", ""],
    ] as const)
      await expect(llamarConsultaRevision(kb, nodo, rev, nunca)).rejects.toThrow(TypeError);
  });
});

describe("quien pidió la revisión (kb/review.pending): lo que contesta MAE 0.14.260", () => {
  // MAE contesta siempre requested_by { label: null } (review/reads.rs), aunque su ejemplo traiga una
  // etiqueta: lo vio la prueba de punta a punta contra el demonio (pruebas/navegador/entorno/
  // oidc-revision.spec.ts). Nulo es «no lo dice».
  const conQuien = (quien: unknown): Obj => {
    const e = EJEMPLOS.find(
      (x) =>
        x.method === "kb/review.pending" &&
        ((x.response["result"] as Obj | undefined)?.["requests"] as unknown[] | undefined)?.length,
    );
    if (!e) throw new Error("sin un ejemplo de kb/review.pending con solicitudes");
    const r = structuredClone(e.response);
    const primera = ((r["result"] as Obj)["requests"] as Obj[])[0];
    if (!primera) throw new Error("sin solicitudes");
    primera["requested_by"] = quien;
    return r;
  };
  const quienDe = (r: unknown) => ((r as Obj)["requests"] as Obj[])[0]?.["requested_by"];

  it("label null: se lee, sin quién", () => {
    expect(quienDe(leerRespuesta("kb/review.pending", conQuien({ label: null })))).toEqual({});
  });
  it("con su etiqueta (el ejemplo de MAE): la etiqueta", () => {
    expect(quienDe(leerRespuesta("kb/review.pending", conQuien({ label: "Requester" })))).toEqual({
      label: "Requester",
    });
  });
  it("una etiqueta vacía, o que no es texto: FormaInvalida", () => {
    for (const mal of [{ label: "" }, { label: 3 }, { member: false }, null, "Requester"])
      expect(lanza(() => leerRespuesta("kb/review.pending", conQuien(mal)))).toBeInstanceOf(
        FormaInvalida,
      );
  });
});

describe("forbid_self_approval en la política (MAE #1318)", () => {
  const ejemplo = BIEN.find((e) => e.method === "kb/review.policy");
  if (ejemplo === undefined) throw new Error("no hay un ejemplo de kb/review.policy");
  const con = (valor: unknown) => {
    const resultado = structuredClone(ejemplo.response["result"]) as Obj;
    (resultado["policy"] as Obj)["forbid_self_approval"] = valor;
    return { ...ejemplo.response, result: resultado };
  };
  it("se lee cuando viene, y no aparece si un demonio de antes no lo manda", () => {
    expect(leerRespuesta("kb/review.policy", con(true)).policy.forbid_self_approval).toBe(true);
    expect(leerRespuesta("kb/review.policy", con(false)).policy.forbid_self_approval).toBe(false);
    // Sin el campo, como lo manda un demonio de antes de 0.14.338.
    const sinCampo = structuredClone(ejemplo.response["result"]) as Obj;
    delete (sinCampo["policy"] as Obj)["forbid_self_approval"];
    expect(
      "forbid_self_approval" in
        leerRespuesta("kb/review.policy", { ...ejemplo.response, result: sinCampo }).policy,
    ).toBe(false);
  });
  it("de otro tipo, no se lee", () => {
    for (const v of ["true", 1, null, {}])
      expect(
        lanza(() => leerRespuesta("kb/review.policy", con(v))),
        JSON.stringify(v),
      ).toBeInstanceOf(FormaInvalida);
  });
});
