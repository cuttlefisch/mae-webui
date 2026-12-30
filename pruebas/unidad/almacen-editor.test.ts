// SPDX-License-Identifier: GPL-3.0-or-later
// Lo que muestran las páginas del almacén de documentos aprobados (src/editor/almacen.ts), a partir
// de los ejemplos de MAE (pruebas/datos/revisiones/): las filas y las acciones de cada solicitud
// pendiente («Revisado» solo si la política lo pide), la tira del estado de un documento, la
// petición de revisión de un conjunto (la misma que la de los ejemplos), los actos, un texto para
// cada negativa, la lista maestra, la historia de una solicitud y sus CSV.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  ACCIONES,
  actoDe,
  adjuntoVigente,
  anulacionDe,
  errorDePdf,
  fuenteDeRevision,
  huellaParaAprobar,
  MAX_PDF_BYTES,
  textoAprobacion,
  huellaCorta,
  motivoValido,
  pedidoDeConjunto,
  MAX_MOTIVO_BYTES,
  MAX_NODOS_CONJUNTO,
  MAX_NOMBRE_CONJUNTO_BYTES,
  textoDeError,
  unirPendientes,
  vistaSolicitud,
  type Accion,
  conReconocimiento,
  esBloqueoSuave,
  excepcionPosible,
  reconocibleSegunMae,
  seOfreceExcepcion,
  type ActoPedido,
  marcaDeExcepcion,
  codigoDe,
  codigoValido,
  esperaEntradaEnVigor,
  todoAprobado,
} from "../../src/editor/almacen.ts";
import { requestRefusal } from "../../src/editor/fila-revision.ts";
import {
  NO_ROUTE,
  condicionDe,
  ErrorRevision,
  errorDe,
  ESTADOS,
  FormaInvalida,
  leerConsultaRevision,
  leerTituloDeRevision,
  leerRespuesta,
  METODOS_REVISION,
  peticionRevision,
  TIPO_DESCONOCIDO,
  TIPOS_ERROR,
  type Adjunto,
  type MetodoRevision,
  type Solicitud,
} from "../../src/editor/revisiones.ts";
import {
  campoCsv,
  csv,
  csvHistoria,
  csvListaMaestra,
  filasListaMaestra,
  columnasListaMaestra,
  celdasListaMaestra,
  derogacionDe,
  historiaDeSolicitud,
  registroDeLaKb,
  SIN_VALOR,
  nombreCsv,
  unirEnVigor,
} from "../../src/editor/almacen.ts";
import type { EventoExportado, FilaEnVigor } from "../../src/editor/revisiones.ts";
import { enlaceDeRevision, leerParametros } from "../../src/editor/parametros.ts";
import { PUBLISHED_TEXT } from "../../src/editor/textos-publicada.ts";
import { REVISION_TEXT } from "../../src/editor/textos-revision.ts";
import { MAX_PDF } from "../../src/servicio/bff/pasarela-revisiones.ts";
import { ejemplosRpc, type Ejemplo } from "../comun/datos-revisiones.ts";

/** Los textos, en el idioma por omisión de la interfaz (el inglés). */
const T = REVISION_TEXT.en;

type Obj = Record<string, unknown>;

const EJEMPLOS = ejemplosRpc();
const deMetodo = (m: string): Ejemplo[] => EJEMPLOS.filter((e) => e.method === m);
const bien = (m: string): Ejemplo[] => deMetodo(m).filter((e) => "result" in e.response);
const params = (e: Ejemplo): Obj => e.request["params"] as Obj;
/** Un objeto sin la clave `k`. */
function sin(o: Obj, k: string): Obj {
  return Object.fromEntries(Object.entries(o).filter(([c]) => c !== k));
}

const PENDIENTES = bien("kb/review.pending").flatMap(
  (e) => leerRespuesta("kb/review.pending", e.response).requests,
);
const ESTADOS_DOC = bien("kb/review.status").map((e) => ({
  nombre: e.nombre,
  estado: leerRespuesta("kb/review.status", e.response),
}));

describe("las solicitudes pendientes", () => {
  it("los ejemplos traen alguna, con revisiones", () => {
    expect(PENDIENTES.length).toBeGreaterThan(0);
    for (const s of PENDIENTES) expect(s.revisions.length).toBeGreaterThan(0);
  });

  it("cada solicitud de los ejemplos da una fila por revisión, con su código, su estado y su espera", () => {
    for (const s of PENDIENTES) {
      const v = vistaSolicitud(s, T);
      expect(v.request_id).toBe(s.request_id);
      expect(v.conjunto).toBe(s.set_name);
      expect(v.motivo).toBe(s.reason);
      expect(v.filas.map((f) => f.revision_id)).toEqual(s.revisions.map((r) => r.revision_id));
      for (const [i, r] of s.revisions.entries()) {
        const f = v.filas[i];
        expect(f?.codigo).toBe(r.doc_code);
        expect(f?.node_id).toBe(r.node_id);
        expect(f?.condicion).toBe(condicionDe(r));
        expect(f?.etiqueta).toBe(T.conditions[condicionDe(r)]);
        expect(f?.espera).toHaveLength(
          s.waiting_for.filter((e) => e.revision_id === r.revision_id).length,
        );
      }
    }
  });

  it("el ejemplo de MAE, entero: qué muestra y qué ofrece", () => {
    const s = PENDIENTES.find((x) => x.request_id === "rq-01a7c2");
    if (s === undefined) throw new Error("falta rq-01a7c2 en pending.json");
    expect(vistaSolicitud(s, T)).toEqual({
      request_id: "rq-01a7c2",
      conjunto: "Purchasing procedures",
      solicitante: "Requester",
      solicitada: "2000-01-03T09:00:00.000Z",
      motivo: "Annual revision of the purchasing procedures.",
      filas: [
        {
          revision_id: "rv-01a7c2-1",
          node_id: "1d0c4a2e-6b7f-4e18-9a3c-2f5d6e7a8b91",
          codigo: "PRO-1",
          condicion: "aprobada",
          etiqueta: T.conditions.aprobada,
          espera: [],
          acciones: [],
          adjuntos: ["pdf_firmado", "anular"],
        },
        {
          revision_id: "rv-01a7c2-2",
          node_id: "2e1d5b3f-7c80-4f29-8b4d-3a6e7f8b9ca2",
          codigo: "PRO-2",
          condicion: "en_revision",
          etiqueta: T.conditions.en_revision,
          espera: ["approve: quality-approvers"],
          acciones: ["aprobar", "rechazar"],
          adjuntos: ["pdf_revision", "anular"],
        },
        {
          revision_id: "rv-01a7c2-3",
          node_id: "3f2e6c40-8d91-4a3a-9c5e-4b7f8a9cadb3",
          codigo: "PRO-3",
          condicion: "en_revision",
          etiqueta: T.conditions.en_revision,
          espera: ["approve: quality-approvers"],
          acciones: ["aprobar", "rechazar"],
          adjuntos: ["pdf_revision", "anular"],
        },
      ],
      espera: [],
      acciones: ["retirar"],
    });
  });

  it("en español, la misma solicitud sale con los textos de siempre (el catálogo es_ES no cambió)", () => {
    const s = PENDIENTES.find((x) => x.request_id === "rq-01a7c2");
    if (s === undefined) throw new Error("falta rq-01a7c2 en pending.json");
    const v = vistaSolicitud(s, REVISION_TEXT.es);
    expect(v.filas.map((f) => f.etiqueta)).toEqual(["Aprobada", "En revisión", "En revisión"]);
    expect(v.filas[1]?.espera).toEqual(["aprobar: quality-approvers"]);
    expect(REVISION_TEXT.es.page.actions).toEqual({
      revisado: "Revisado",
      aprobar: "Aprobar",
      rechazar: "Rechazar",
      retirar: "Retirar",
      publicar: "Poner en vigor",
    });
  });

  it("«Revisado» solo en la revisión que MAE dice que espera una revisión (waiting_for, capacity review), con o sin política leída", () => {
    // rq-01a7c2, el ejemplo de MAE: sus revisiones en revisión esperan solo la aprobación.
    const base = PENDIENTES.find((x) => x.request_id === "rq-01a7c2");
    if (base === undefined) throw new Error("falta rq-01a7c2 en pending.json");
    const ofrecen = (x: Solicitud) =>
      vistaSolicitud(x, T)
        .filas.filter((f) => f.acciones.includes("revisado"))
        .map((f) => f.revision_id);
    expect(ofrecen(base)).toEqual([]);
    // Lo que MAE manda cuando la política pide «reviewed» (required_acts) o una rebaja de la
    // clasificación lo pide (MAE #1325, K4): la espera, en la revisión que toca.
    const espera = (revision_id: string) => ({
      capacity: "review",
      performer: { group: "quality-reviewers" },
      performers: [{ group: "quality-reviewers" }],
      revision_id,
    });
    const con = (...ids: string[]): Solicitud => ({
      ...base,
      waiting_for: [...base.waiting_for, ...ids.map(espera)],
    });
    expect(ofrecen(con("rv-01a7c2-2"))).toEqual(["rv-01a7c2-2"]);
    expect(ofrecen(con("rv-01a7c2-2", "rv-01a7c2-3"))).toEqual(["rv-01a7c2-2", "rv-01a7c2-3"]);
    // La aprobada (rv-01a7c2-1) no se revisa aunque se espere; una espera sin revision_id, tampoco.
    expect(ofrecen(con("rv-01a7c2-1"))).toEqual([]);
    const deLaSolicitud: Solicitud["waiting_for"][number] = {
      capacity: "review",
      performer: { group: "quality-reviewers" },
      performers: [{ group: "quality-reviewers" }],
    };
    expect(ofrecen({ ...base, waiting_for: [...base.waiting_for, deLaSolicitud] })).toEqual([]);
    // Otra capacidad en la misma revisión no es una revisión.
    expect(
      ofrecen({ ...base, waiting_for: [{ ...espera("rv-01a7c2-2"), capacity: "approve" }] }),
    ).toEqual([]);
  });

  it("las negativas de la clasificación (MAE #1325) tienen su texto en los dos idiomas", () => {
    for (const idioma of ["es", "en"] as const) {
      const R = REVISION_TEXT[idioma];
      for (const kind of ["classification_missing", "vocabulary_violation"]) {
        const err = errorDe("kb/review.approve", { code: -32603, data: { kind } });
        expect(textoDeError(err, R)).toEqual({ texto: R.page.errors[kind], codigo: kind });
        expect(requestRefusal(kind, R)).toEqual({ texto: R.request.refusals[kind], codigo: "" });
        expect(R.page.errors[kind]).toMatch(/clasificación|classification/);
      }
      // Al aprobar o al entrar en vigor lo revisado ya no cambia: primero se retira la solicitud
      // (ADR-113 enmienda 7, K2; MAE classification.rs: «its request is withdrawn and made again»).
      expect(R.page.errors["classification_missing"]).toMatch(
        /retirar esta solicitud|withdraw this request/,
      );
    }
  });

  it("qué se ofrece depende solo de los estados y de las revisiones que esperan una revisión (waiting_for)", () => {
    const ejecutor = fc.oneof(
      fc.record({ group: fc.string({ minLength: 1 }) }),
      fc.record({ label: fc.string({ minLength: 1 }) }),
      fc.record({ member: fc.string({ minLength: 1 }) }),
    );
    const estado = fc.constantFrom(...ESTADOS);
    const solicitud = fc.record({
      estado,
      revisiones: fc.array(estado, { minLength: 1, maxLength: 6 }),
      quien: ejecutor,
      esperanRevision: fc.subarray([0, 1, 2, 3, 4, 5]),
    });
    fc.assert(
      fc.property(solicitud, ({ estado: e, revisiones, quien, esperanRevision }) => {
        const s: Solicitud = {
          request_id: "rq",
          set_name: null,
          state: e,
          requested_by: quien,
          requested_at: "2000-01-01T00:00:00.000Z",
          reason: null,
          in_force_on_approval: false,
          revisions: revisiones.map((st, i) => ({
            revision_id: `rv-${String(i)}`,
            node_id: `n-${String(i)}`,
            doc_code: null,
            state: st,
          })),
          waiting_for: esperanRevision.map((i) => ({
            capacity: "review",
            performer: quien,
            performers: [quien],
            revision_id: `rv-${String(i)}`,
          })),
        };
        const v = vistaSolicitud(s, T);
        for (const [i, st] of revisiones.entries()) {
          const revisado = esperanRevision.includes(i);
          const esperado: Accion[] =
            st === "in_review"
              ? [...(revisado ? (["revisado"] as const) : []), "aprobar", "rechazar"]
              : [];
          expect(v.filas[i]?.acciones).toEqual(esperado);
          expect(v.filas[i]?.adjuntos).toEqual(
            st === "in_review"
              ? ["pdf_revision", "anular"]
              : st === "approved"
                ? ["pdf_firmado", "anular"]
                : [],
          );
        }
        // Retirar, como MAE (methods.rs, OPEN_STATES): la solicitud y cada revisión, aún abiertas. Una
        // en vigor sigue en kb/review.pending con la solicitud «in_review» (MAE 0.14.260): sin retirar.
        const abierta = (x: string) => x === "in_review" || x === "approved";
        expect(v.acciones).toEqual(abierta(e) && revisiones.every(abierta) ? ["retirar"] : []);
      }),
    );
  });

  it("la espera muestra la capacidad y quién: etiqueta, grupo o miembro; una capacidad nueva, tal cual", () => {
    const s = PENDIENTES[0];
    if (s === undefined) throw new Error("sin pendientes");
    const r0 = s.revisions[0]?.revision_id ?? "";
    const v = vistaSolicitud(
      {
        ...s,
        waiting_for: [
          {
            capacity: "review",
            revision_id: r0,
            performer: { label: "Calidad", group: "g" },
            performers: [{ label: "Calidad", group: "g" }],
          },
          {
            capacity: "approve",
            revision_id: r0,
            performer: { member: "SHA256:abc" },
            performers: [{ member: "SHA256:abc" }, { label: "Dirección", group: "d" }],
          },
          { capacity: "publish", performer: { group: "dirección" }, performers: [] },
        ],
      },
      T,
    );
    // Todos los que pueden, con «o»; sin la lista, el de siempre.
    expect(v.filas[0]?.espera).toEqual(["review: Calidad", "approve: SHA256:abc or Dirección"]);
    expect(v.espera).toEqual(["publish: dirección"]);
    expect(Object.keys(T.capacities).sort()).toEqual(["approve", "review"]);
  });

  it("al pedir otra página, una solicitud que ya estaba no se repite", () => {
    const [a] = PENDIENTES;
    if (a === undefined) throw new Error("sin pendientes");
    const b = { ...a, request_id: "rq-b" };
    const c = { ...a, request_id: "rq-c" };
    const a2 = { ...a, reason: "otro" };
    expect(unirPendientes([a, b], [a2, c])).toEqual([a2, b, c]);
    expect(unirPendientes([], [a, b])).toEqual([a, b]);
    expect(unirPendientes([a], [])).toEqual([a]);
  });
});

describe("los actos", () => {
  /** El primer ejemplo de `metodo` cuyo nombre (o caso) es `nombre`. */
  function ejemplo(metodo: MetodoRevision, nombre: string): Ejemplo {
    const e = deMetodo(metodo).find((x) => x.nombre === nombre);
    if (e === undefined) throw new Error(`falta el ejemplo «${nombre}» de ${metodo}`);
    return e;
  }
  /** La petición del acto, como la manda llamarRevision, frente a la del ejemplo. */
  function igualAlEjemplo(a: ReturnType<typeof actoDe>, e: Ejemplo): void {
    expect(a).not.toBeNull();
    if (a === null) return;
    expect(a.metodo).toBe(e.method);
    expect(a.params).toEqual(params(e));
    expect(peticionRevision(a.metodo, a.params as never, e.request["id"] as number)).toEqual(
      e.request,
    );
  }

  it("aprobar, rechazar, retirar y revisado mandan lo mismo que los ejemplos de MAE", () => {
    const ap = ejemplo("kb/review.approve", "not on the approver list");
    const p = params(ap);
    igualAlEjemplo(
      actoDe("aprobar", p["kb_id"] as string, "rq-01a7c2", p["revision_id"] as string),
      ap,
    );
    const re = ejemplo("kb/review.reject", "reject one member of the set of three");
    const pr = params(re);
    igualAlEjemplo(
      actoDe(
        "rechazar",
        pr["kb_id"] as string,
        pr["request_id"] as string,
        pr["revision_id"] as string,
        `  ${pr["reason"] as string}\n`,
      ),
      re,
    );
    const re2 = ejemplo("kb/review.withdraw", "withdraw");
    const pw = params(re2);
    igualAlEjemplo(
      actoDe(
        "retirar",
        pw["kb_id"] as string,
        pw["request_id"] as string,
        null,
        pw["reason"] as string,
      ),
      re2,
    );
    for (const nombre of ["reviewed", "not on the reviewer list"]) {
      const ac = ejemplo("kb/review.act", nombre);
      const pa = params(ac);
      igualAlEjemplo(
        actoDe(
          "revisado",
          pa["kb_id"] as string,
          "rq-01a7c2",
          pa["revision_id"] as string,
          (pa["comment"] as string | undefined) ?? "   ",
        ),
        ac,
      );
    }
  });

  it("aprobar con la huella del PDF de la revisión manda lo mismo que el ejemplo de MAE", () => {
    const ap = ejemplo("kb/review.approve", "first member of three approved");
    const p = params(ap);
    igualAlEjemplo(
      actoDe(
        "aprobar",
        p["kb_id"] as string,
        "rq-01a7c2",
        p["revision_id"] as string,
        "",
        p["rendered_pdf_sha256"] as string,
      ),
      ap,
    );
    // Sin huella, no lleva el campo (ni null).
    const sinHuella = actoDe("aprobar", "kb", "rq", "rv", "", null);
    expect(sinHuella?.params).toEqual({ kb_id: "kb", revision_id: "rv" });
  });

  it("rechazar y retirar sin motivo (o solo con blancos) no mandan nada", () => {
    for (const t of ["", " ", "\n\t "]) {
      expect(motivoValido(t)).toBeNull();
      expect(actoDe("rechazar", "kb", "rq", "rv", t)).toBeNull();
      expect(actoDe("retirar", "kb", "rq", null, t)).toBeNull();
    }
    // Sin revisión, solo retirar (que es de la solicitud entera).
    for (const a of ["aprobar", "rechazar", "revisado"] as const)
      expect(actoDe(a, "kb", "rq", null, "motivo")).toBeNull();
    expect(ACCIONES.rechazar.entrada).toBe("motivo");
    expect(ACCIONES.retirar.entrada).toBe("motivo");
    expect(ACCIONES.revisado.entrada).toBe("comentario");
    expect(ACCIONES.aprobar.entrada).toBeNull();
  });
});

describe("la huella abreviada y las condiciones", () => {
  it("sus primeras 12 cifras y «…»; una corta, entera", () => {
    expect(huellaCorta("f7c6988ef6a00e55746c4e675557f9bc0690b0f87e613103a618a6b0c348e486")).toBe(
      "f7c6988ef6a0…",
    );
    expect(huellaCorta("abc")).toBe("abc");
  });

  it("cada condición tiene su texto, y ninguno se repite", () => {
    const textos = Object.values(T.conditions);
    expect(new Set(textos).size).toBe(textos.length);
    for (const t of textos) expect(t.trim()).not.toBe("");
  });
});

describe("pedir la revisión de un conjunto", () => {
  const PEDIDOS = deMetodo("kb/review.request");

  it("da los mismos parámetros que cada ejemplo de MAE, sin in_force_on_approval (lo decide la KB)", () => {
    let comprobados = 0;
    for (const e of PEDIDOS) {
      const p = params(e);
      if (typeof p["reason"] !== "string") continue;
      const r = pedidoDeConjunto(
        p["kb_id"] as string,
        p["nodes"] as { node_id: string; version: string }[],
        (p["set_name"] as string | undefined) ?? "",
        p["reason"],
      );
      expect(r).toEqual({ ok: true, params: sin(p, "in_force_on_approval") });
      if (!r.ok) continue;
      expect(r.params).not.toHaveProperty("in_force_on_approval");
      // Y la petición entera, la del ejemplo sin esa clave.
      expect(peticionRevision("kb/review.request", r.params, e.request["id"] as number)).toEqual({
        ...e.request,
        params: sin(p, "in_force_on_approval"),
      });
      comprobados++;
    }
    expect(comprobados).toBeGreaterThanOrEqual(2);
    expect(PEDIDOS.some((e) => params(e)["set_name"] === "Purchasing procedures")).toBe(true);
  });

  it("sin motivo, como el ejemplo «no reason given», no se pide", () => {
    const e = PEDIDOS.find((x) => x.nombre === "no reason given");
    if (e === undefined) throw new Error("falta el ejemplo «no reason given»");
    const p = params(e);
    expect(pedidoDeConjunto(p["kb_id"] as string, p["nodes"] as never, "", "")).toEqual({
      ok: false,
      problema: "no_reason",
    });
    expect(pedidoDeConjunto("kb", [{ node_id: "n", version: "v" }], "x", " \n ").ok).toBe(false);
  });

  it("sin nodos, con uno repetido o sin versión, no se pide, y dice por qué (su código)", () => {
    const problema = (r: ReturnType<typeof pedidoDeConjunto>) => (r.ok ? null : r.problema);
    expect(problema(pedidoDeConjunto("kb", [], "", "m"))).toBe("no_documents");
    const n = { node_id: "n", version: "v" };
    expect(problema(pedidoDeConjunto("kb", [n, { ...n, version: "w" }], "", "m"))).toBe("repeated");
    expect(problema(pedidoDeConjunto("kb", [{ node_id: "n", version: "" }], "", "m"))).toBe(
      "missing_version",
    );
  });

  it("los topes de MAE: 50 documentos; el motivo y el nombre, en bytes de UTF-8 (no en caracteres)", () => {
    const nodos = (k: number) =>
      Array.from({ length: k }, (_, i) => ({ node_id: `n${String(i)}`, version: "v" }));
    expect(pedidoDeConjunto("kb", nodos(MAX_NODOS_CONJUNTO), "", "m").ok).toBe(true);
    expect(pedidoDeConjunto("kb", nodos(MAX_NODOS_CONJUNTO + 1), "", "m").ok).toBe(false);
    const n = nodos(1);
    // «ñ» son 2 bytes: 1024 caben en 2048; uno más, no (aunque sean 1025 caracteres).
    expect(pedidoDeConjunto("kb", n, "", "ñ".repeat(MAX_MOTIVO_BYTES / 2)).ok).toBe(true);
    expect(pedidoDeConjunto("kb", n, "", `${"ñ".repeat(MAX_MOTIVO_BYTES / 2)}a`).ok).toBe(false);
    expect(pedidoDeConjunto("kb", n, "ñ".repeat(MAX_NOMBRE_CONJUNTO_BYTES / 2), "m").ok).toBe(true);
    expect(pedidoDeConjunto("kb", n, `${"ñ".repeat(MAX_NOMBRE_CONJUNTO_BYTES / 2)}a`, "m").ok).toBe(
      false,
    );
    // Los blancos de los extremos no cuentan.
    expect(pedidoDeConjunto("kb", n, ` ${"a".repeat(MAX_NOMBRE_CONJUNTO_BYTES)} `, "m").ok).toBe(
      true,
    );
  });

  it("el nombre del conjunto y el motivo van sin los blancos de los extremos; un nombre vacío no va", () => {
    const n = [{ node_id: "n", version: "v" }];
    expect(pedidoDeConjunto("kb", n, "  Compras ", " motivo\n")).toEqual({
      ok: true,
      params: { kb_id: "kb", nodes: n, set_name: "Compras", reason: "motivo" },
    });
    const r = pedidoDeConjunto("kb", n, "   ", "m");
    expect(r.ok && !("set_name" in r.params)).toBe(true);
  });
});

describe("los textos de los errores", () => {
  it("cada kind de TIPOS_ERROR tiene su texto, y no hay textos de kinds que no estén", () => {
    for (const lang of ["es", "en"] as const) {
      const textos = REVISION_TEXT[lang].page.errors;
      // Los nuestros (http_<estado>, NO_ROUTE) no son kinds de MAE.
      const kinds = Object.keys(textos).filter((k) => !k.startsWith("http_") && k !== NO_ROUTE);
      expect([...TIPOS_ERROR].filter((k) => !kinds.includes(k))).toEqual([]);
      expect(kinds.filter((k) => !TIPOS_ERROR.has(k))).toEqual([]);
      for (const t of Object.values(textos)) expect(t.trim()).not.toBe("");
    }
  });

  it("cada negativa de los ejemplos sale con su texto y su kind", () => {
    const nuestros = METODOS_REVISION as readonly string[];
    let n = 0;
    for (const e of EJEMPLOS) {
      if (!nuestros.includes(e.method) || !("error" in e.response)) continue;
      const err = errorDe(e.method, e.response["error"]);
      const t = textoDeError(err, T);
      expect(t.codigo).toBe(err.kind);
      expect(t.texto).toBe(T.page.errors[err.kind]);
      n++;
    }
    expect(n).toBeGreaterThan(10);
  });

  it("un método que el MAE de ahora no tiene (-32601, sin kind): «aún no lo ofrece», no «no se pudo»", () => {
    // Lo que contesta MAE 0.14.260 a kb/review.in_force (shared/mcp protocol.rs, method_not_found).
    const sinMetodo = errorDe("kb/review.in_force", {
      code: -32601,
      message: "Unknown method: kb/review.in_force",
    });
    for (const idioma of ["es", "en"] as const) {
      const R = REVISION_TEXT[idioma];
      expect(textoDeError(sinMetodo, R)).toEqual({ texto: R.page.notOffered, codigo: "-32601" });
      // Otra negativa sin kind sigue siendo «no se pudo», con su desconocido.
      const otra = errorDe("kb/review.in_force", { code: -32603, message: "x" });
      expect(textoDeError(otra, R).texto).toBe(R.page.errorUnknown("desconocido"));
    }
  });

  it("agent_forbidden: a quién pedir que confirme la clave (IT), con el buzón si se da; sin él, el texto de la lista", () => {
    const err = new ErrorRevision("kb/review.approve", "agent_forbidden");
    for (const idioma of ["es", "en"] as const) {
      const R = REVISION_TEXT[idioma];
      expect(textoDeError(err, R)).toEqual({
        texto: R.page.errors["agent_forbidden"],
        codigo: "agent_forbidden",
      });
      const con = textoDeError(err, R, "acceso@empresa.example").texto;
      expect(con.endsWith(": acceso@empresa.example."), con).toBe(true);
      // Nunca como si la persona pudiera confirmarla, ni «sistemas»; IT.
      expect(con).toContain("IT");
      expect(con).not.toMatch(/sistemas|confírmala|confirm it yourself/i);
      // Otra negativa no lleva el buzón.
      expect(
        textoDeError(new ErrorRevision("kb/review.approve", "not_approver"), R, "a@b.example")
          .texto,
      ).toBe(R.page.errors["not_approver"]);
    }
    expect(textoDeError(err, REVISION_TEXT.es, "it@empresa.example").texto).toBe(
      "Tu clave aún no está confirmada como de una persona. Pide a IT que la confirme si te toca aprobar o adjuntar el PDF firmado en esta KB: it@empresa.example.",
    );
  });

  it("un kind desconocido, con un texto genérico que lo nombra", () => {
    for (const k of ["otro_kind_nuevo", TIPO_DESCONOCIDO, "http_418"]) {
      const t = textoDeError(new ErrorRevision("kb/review.approve", k), T);
      expect(t.codigo).toBe(k);
      expect(t.texto).toContain(k);
    }
  });

  it("las negativas del servidor, la forma inválida y un fallo de la red", () => {
    // NO_ROUTE: la ruta no está (#13: la demostración local sirve el editor sin el servidor de mae-web).
    for (const k of ["http_401", "http_403", NO_ROUTE, "http_429", "http_502"])
      expect(textoDeError(new ErrorRevision("m", k, { estado: 401 }), T)).toEqual({
        texto: T.page.errors[k],
        codigo: k,
      });
    expect(textoDeError(new FormaInvalida("kb/review.pending.result.requests"), T)).toEqual({
      texto: T.page.badShape,
      codigo: "kb/review.pending.result.requests",
    });
    expect(textoDeError(new TypeError("Failed to fetch"), T)).toEqual({
      texto: T.page.noServer,
      codigo: "Failed to fetch",
    });
  });
});

describe("la lista maestra", () => {
  const filas: FilaEnVigor[] = bien("kb/review.in_force").flatMap(
    (e) => leerRespuesta("kb/review.in_force", e.response).rows,
  );

  it("una fila por documento: su estado, quién aprobó (la importada, marcada) y su registro", () => {
    expect(filas).toHaveLength(3);
    const v = filasListaMaestra(filas, T);
    expect(v[0]).toEqual({
      node_id: "3f2e6c40-8d91-4a3a-9c5e-4b7f8a9cadb3",
      revision_id: "rv-01a7c2-3",
      codigo: "IT-3",
      titulo: "Receiving goods",
      rev: "2",
      estado: T.conditions.en_vigor,
      desde: "2000-01-05T08:00:00.000Z",
      aprobadoPor: "Approver",
      registro: T.inForce.records.act,
      huella: "—",
      clasificacion: "internal",
    });
    expect(v[1]).toMatchObject({
      codigo: "PRO-1",
      rev: "0",
      aprobadoPor: T.inForce.imported("Example Approver"),
      registro: T.inForce.records.signed_pdf,
      huella: "f7c6988ef6a00e55746c4e675557f9bc0690b0f87e613103a618a6b0c348e486",
    });
    expect(v.map((f) => f.codigo)).toEqual(["IT-3", "PRO-1", "PRO-2"]);
  });

  it("sin código ni aprobador: el texto de «sin código» y «—»", () => {
    const [f] = filas;
    if (f === undefined) throw new Error("falta la fila");
    const [v] = filasListaMaestra([{ ...f, code: null, approver: null, imported: true }], T);
    expect(v).toMatchObject({ codigo: T.page.noCode, aprobadoPor: T.inForce.imported("—") });
  });

  it("el CSV: la cabecera en el idioma de la interfaz y una línea por documento, con CRLF", () => {
    const t = csvListaMaestra(filasListaMaestra(filas, T), T);
    expect(t.split("\r\n")).toEqual([
      "Code,Title,Revision,Status,In force since,Approved by,Approval record,Signed PDF hash (SHA-256),Classification",
      "IT-3,Receiving goods,2,In force,2000-01-05T08:00:00.000Z,Approver,act in the system,—,internal",
      "PRO-1,Purchasing,0,In force,2000-01-01T00:00:00.000Z,Example Approver (imported),signed PDF,f7c6988ef6a00e55746c4e675557f9bc0690b0f87e613103a618a6b0c348e486,internal",
      "PRO-2,Supplier evaluation,1,In force,2000-01-05T08:00:00.000Z,Approver,act in the system,—,restricted",
      "",
    ]);
  });

  it("la clasificación (MAE #1325): sin ninguna, no hay columna; con alguna, «—» en las demás", () => {
    const sin = filasListaMaestra(
      filas.map((f) => ({ ...f, marking: null })),
      T,
    );
    expect(columnasListaMaestra(sin, T)).toEqual(T.inForce.columns);
    expect(celdasListaMaestra(sin).map((c) => c.length)).toEqual([8, 8, 8]);
    const una = filasListaMaestra(
      filas.map((f, i) => ({ ...f, marking: i === 1 ? "public" : null })),
      T,
    );
    expect(columnasListaMaestra(una, T)).toEqual([...T.inForce.columns, "Classification"]);
    expect(celdasListaMaestra(una).map((c) => c[8])).toEqual(["—", "public", "—"]);
  });

  it("una página más: el documento que ya estaba no se repite, vale su fila nueva en su sitio", () => {
    const [a, b, c] = filas;
    if (a === undefined || b === undefined || c === undefined) throw new Error("faltan filas");
    const a2 = { ...a, rev: 9 };
    expect(unirEnVigor([a, b], [a2, c])).toEqual([a2, b, c]);
    expect(unirEnVigor([], [c, c])).toEqual([c]);
  });
});

describe("el CSV", () => {
  it("entrecomilla lo que lleva coma, comilla o salto de línea, y duplica las comillas", () => {
    expect(campoCsv("sin nada")).toBe("sin nada");
    expect(campoCsv("a,b")).toBe('"a,b"');
    expect(campoCsv('dijo "sí"')).toBe('"dijo ""sí"""');
    expect(campoCsv("dos\nlíneas")).toBe('"dos\nlíneas"');
    expect(campoCsv("dos\r\nlíneas")).toBe('"dos\r\nlíneas"');
    expect(
      csv([
        ["a", "b,c"],
        ['"', ""],
      ]),
    ).toBe('a,"b,c"\r\n"""",\r\n');
  });

  it("lo que empieza como una fórmula (= + - @ tab CR) lleva una comilla simple delante", () => {
    expect(campoCsv("=HYPERLINK(1)")).toBe("'=HYPERLINK(1)");
    expect(campoCsv("+1")).toBe("'+1");
    expect(campoCsv("-1")).toBe("'-1");
    expect(campoCsv("@SUM")).toBe("'@SUM");
    expect(campoCsv("\t=1")).toBe("'\t=1");
    expect(campoCsv("\r=1")).toBe('"\'\r=1"');
    expect(campoCsv("=a,b")).toBe('"\'=a,b"');
    // Solo al principio: dentro del campo no abre nada.
    expect(campoCsv("a=b-c+d@e")).toBe("a=b-c+d@e");
    expect(campoCsv("2000-01-01")).toBe("2000-01-01");
  });

  it("se lee igual que se escribió (salvo la comilla de una fórmula) y ningún campo abre una", () => {
    const caracter = fc.constantFrom(
      "a",
      "ñ",
      ",",
      '"',
      "\r",
      "\n",
      "=",
      "+",
      "-",
      "@",
      "\t",
      "'",
      " ",
    );
    const campo = fc.string({ unit: caracter, maxLength: 8 });
    fc.assert(
      fc.property(
        fc.array(fc.array(campo, { minLength: 1, maxLength: 4 }), { maxLength: 4 }),
        (filas) => {
          const leidas = leerCsv(csv(filas));
          expect(leidas).toEqual(
            filas.map((f) => f.map((v) => (/^[=+\-@\t\r]/.test(v) ? `'${v}` : v))),
          );
          for (const f of leidas) for (const v of f) expect(v).not.toMatch(/^[=+\-@\t\r]/);
        },
      ),
    );
  });

  it("el nombre del fichero: lo que no es seguro, cambiado por «_»", () => {
    expect(nombreCsv("lista-maestra", "0b8c5d0e-3f4a")).toBe("lista-maestra-0b8c5d0e-3f4a.csv");
    expect(nombreCsv("historia", "../rq 1\\x")).toBe("historia-.._rq_1_x.csv");
  });
});

/** Un lector de CSV (RFC 4180), solo para las pruebas: cada línea acaba en CRLF. */
function leerCsv(t: string): string[][] {
  const filas: string[][] = [];
  let fila: string[] = [];
  let i = 0;
  while (i < t.length) {
    let v = "";
    if (t[i] === '"') {
      i++;
      for (;;) {
        const j = t.indexOf('"', i);
        if (j < 0) throw new Error("comilla sin cerrar");
        v += t.slice(i, j);
        i = j + 1;
        if (t[i] === '"') {
          v += '"';
          i++;
        } else break;
      }
    } else {
      let j = i;
      while (j < t.length && t[j] !== "," && t[j] !== "\r") j++;
      v = t.slice(i, j);
      if (/["\n]/.test(v)) throw new Error(`campo sin comillas con ${JSON.stringify(v)}`);
      i = j;
    }
    fila.push(v);
    if (t[i] === ",") i++;
    else if (t.startsWith("\r\n", i)) {
      i += 2;
      filas.push(fila);
      fila = [];
    } else throw new Error(`fin de campo inesperado en ${String(i)}`);
  }
  if (fila.length > 0) throw new Error("última línea sin CRLF");
  return filas;
}

describe("la historia de una solicitud", () => {
  const eventos: EventoExportado[] = bien("kb/review.events").flatMap(
    (e) => leerRespuesta("kb/review.events", e.response).events,
  );
  /** Una línea de la cadena con `canonical` como base64 de `bytes`. */
  const linea = (seq: number, bytes: Uint8Array): EventoExportado => ({
    type: "event",
    seq,
    prev_hash: "0".repeat(64),
    canonical: btoa(String.fromCharCode(...bytes)),
    entry_hash: "0".repeat(64),
    sig: "",
  });
  const utf8 = (t: string): Uint8Array => new TextEncoder().encode(t);
  /** Los tres documentos de la solicitud de los ejemplos (ninguno con autoría atestiguada en ellos). */
  const NODOS = [
    "1d0c4a2e-6b7f-4e18-9a3c-2f5d6e7a8b91",
    "2e1d5b3f-7c80-4f29-8b4d-3a6e7f8b9ca2",
    "3f2e6c40-8d91-4a3a-9c5e-4b7f8a9cadb3",
  ];
  /** La fila de un documento de la solicitud sin autoría atestiguada: tras la solicitud (seq 3). */
  const sinAutor = (nodo: string) => ({
    seq: 3,
    hora: "2000-01-03T09:00:00.000Z",
    acto: T.history.noAttestedAuthor,
    quien: SIN_VALOR,
    objeto: nodo,
    detalle: T.history.noAttestedAuthorDetail,
  });

  it("los eventos de la solicitud, en el orden de la cadena: el suyo y el acto sobre una revisión", () => {
    expect(eventos.map((e) => e.seq)).toEqual([1, 2, 3, 4]);
    const h = historiaDeSolicitud([...eventos].reverse(), "rq-01a7c2", T);
    expect(h).toEqual({
      omitidos: 0,
      filas: [
        {
          seq: 3,
          hora: "2000-01-03T09:00:00.000Z",
          acto: T.history.acts.request,
          quien: "SHA256:Qm9vZXhhbXBsZXJlcXVlc3Rlcg",
          objeto: "rv-01a7c2-1, rv-01a7c2-2, rv-01a7c2-3",
          detalle: "Annual revision of the purchasing procedures.",
        },
        ...NODOS.map(sinAutor),
        {
          seq: 4,
          hora: "2000-01-03T09:20:00.000Z",
          acto: T.history.acts["act:reviewed"],
          quien: "SHA256:Qm9vZXhhbXBsZXJldmlld2VyMQ",
          objeto: "rv-01a7c2-1",
          detalle: "Checked against the supplier list.",
        },
      ],
    });
  });

  it("otra solicitud: nada (ni la importación ni el cambio de política)", () => {
    expect(historiaDeSolicitud(eventos, "rq-otra", T)).toEqual({ filas: [], omitidos: 0 });
  });

  it("una línea que no se puede leer no se muestra, y se cuenta", () => {
    const malas: EventoExportado[] = [
      { ...linea(5, utf8("")), canonical: "no es base64!" },
      linea(6, utf8("no es JSON")),
      linea(7, utf8('["un", "array"]')),
      linea(8, new Uint8Array([0x7b, 0xff, 0x7d])),
      linea(9, utf8('{"kind":"act","payload":{"request_id":"rq-01a7c2"}}')),
    ];
    const h = historiaDeSolicitud([...malas, ...eventos], "rq-01a7c2", T);
    expect(h.omitidos).toBe(5);
    expect(h.filas.map((f) => f.seq)).toEqual([3, 3, 3, 3, 4]);
  });

  it("lo hecho pasando el bloqueo suave lo dice, con su motivo; la autoría atestiguada de un nodo de la solicitud, también", () => {
    const aprobacion = linea(
      5,
      utf8(
        JSON.stringify({
          kind: "approve",
          at: "2000-01-06T09:00:00.000Z",
          actor: { principal: "member:approver" },
          payload: {
            revision_id: "rv-01a7c2-1",
            override: {
              self_approval: ["rv-01a7c2-1"],
              unknown_authors: [],
              reason: "Solo estaba yo",
            },
          },
        }),
      ),
    );
    const sinAutores = linea(
      6,
      utf8(
        JSON.stringify({
          kind: "reject",
          at: "2000-01-06T10:00:00.000Z",
          actor: { principal: "member:approver" },
          payload: {
            revision_id: "rv-01a7c2-2",
            reason: "Falta el anexo",
            override: {
              self_approval: [],
              unknown_authors: ["rv-01a7c2-2"],
              reason: "Sembrado sin autor",
            },
          },
        }),
      ),
    );
    const atestiguada = linea(
      7,
      utf8(
        JSON.stringify({
          kind: "authorship_attested",
          at: "2000-01-02T12:00:00.000Z",
          actor: { principal: "operator:local", kind: "operator" },
          payload: {
            node_id: "1d0c4a2e-6b7f-4e18-9a3c-2f5d6e7a8b91",
            author: "SHA256:autor",
            commit: "4f1c2a9d",
            wal_id: 412,
          },
        }),
      ),
    );
    const deOtroNodo = linea(
      8,
      utf8(
        JSON.stringify({
          kind: "authorship_attested",
          at: "2000-01-02T12:00:00.000Z",
          actor: { principal: "operator:local" },
          payload: { node_id: "otro-nodo", author: "SHA256:x", commit: "c" },
        }),
      ),
    );
    const h = historiaDeSolicitud(
      [...eventos, aprobacion, sinAutores, atestiguada, deOtroNodo],
      "rq-01a7c2",
      T,
    );
    // El nodo atestiguado ya no sale como sin autor; los otros dos, sí.
    expect(h.filas.filter((f) => f.acto === T.history.noAttestedAuthor)).toEqual(
      NODOS.slice(1).map(sinAutor),
    );
    expect(h.filas.filter((f) => f.seq >= 5)).toEqual([
      {
        seq: 5,
        hora: "2000-01-06T09:00:00.000Z",
        acto: `${T.history.acts.approve} (${T.history.selfApproval})`,
        quien: "member:approver",
        objeto: "rv-01a7c2-1",
        detalle: "Solo estaba yo",
      },
      {
        seq: 6,
        hora: "2000-01-06T10:00:00.000Z",
        acto: `${T.history.acts.reject} (${T.history.unknownAuthors})`,
        quien: "member:approver",
        objeto: "rv-01a7c2-2",
        detalle: "Falta el anexo — Sembrado sin autor",
      },
      {
        seq: 7,
        hora: "2000-01-02T12:00:00.000Z",
        acto: T.history.acts.authorship_attested,
        quien: "operator:local",
        objeto: "1d0c4a2e-6b7f-4e18-9a3c-2f5d6e7a8b91",
        detalle: `${T.history.author("SHA256:autor")}, ${T.history.commit("4f1c2a9d")}`,
      },
    ]);
    expect(marcaDeExcepcion(null, T)).toBe("");
    expect(marcaDeExcepcion({ self_approval: [], unknown_authors: [], reason: "r" }, T)).toBe("");
  });

  it("el registro entero: una fila por evento de los ejemplos, en el orden de la cadena", () => {
    const h = registroDeLaKb([...eventos].reverse(), T);
    expect(h.omitidos).toBe(0);
    expect(h.filas.map((f) => f.seq)).toEqual(eventos.map((e) => e.seq));
    expect(h.filas.map((f) => f.acto)).not.toContain(T.history.noAttestedAuthor);
  });

  it("una fila del registro es la misma que en la historia de su solicitud", () => {
    const registro = registroDeLaKb(eventos, T).filas;
    const historia = historiaDeSolicitud(eventos, "rq-01a7c2", T).filas;
    const acto = registro.find((f) => f.seq === 4);
    expect(acto).toBeDefined();
    expect(acto).toEqual(historia.find((f) => f.seq === 4));
  });

  it("el objeto de una fila del registro: revisión, revisiones, solicitud, nodo o SIN_VALOR", () => {
    const evento = (seq: number, payload: unknown) =>
      linea(seq, utf8(JSON.stringify({ kind: "act", at: "2000-01-02T12:00:00.000Z", payload })));
    const revisions = [{ revision_id: "rv-1" }, { revision_id: "rv-2" }];
    const payloads = [
      { revision_id: "rv", revisions, request_id: "rq", node_id: "nodo" },
      { revisions, request_id: "rq", node_id: "nodo" },
      { request_id: "rq", node_id: "nodo" },
      { node_id: "nodo" },
      {},
      null,
    ];
    const h = registroDeLaKb(
      payloads.map((p, i) => evento(i + 1, p)),
      T,
    );
    expect(h.filas.map((f) => f.objeto)).toEqual([
      "rv",
      "rv-1, rv-2",
      "rq",
      "nodo",
      SIN_VALOR,
      SIN_VALOR,
    ]);
  });

  it("el registro cuenta las líneas que no se leen; sin eventos, sin filas", () => {
    const malas = [
      { ...linea(5, utf8("")), canonical: "no es base64!" },
      linea(6, utf8('{"kind":"act"}')),
    ];
    const h = registroDeLaKb([...malas, ...eventos], T);
    expect(h.omitidos).toBe(2);
    expect(h.filas.map((f) => f.seq)).toEqual(eventos.map((e) => e.seq));
    expect(registroDeLaKb([], T)).toEqual({ filas: [], omitidos: 0 });
  });

  it("el CSV de la historia: la cabecera y una línea por evento", () => {
    const t = csvHistoria(historiaDeSolicitud(eventos, "rq-01a7c2", T).filas, T);
    expect(t.split("\r\n")).toEqual([
      "Time (UTC),Act,Who,Revision or object,Detail",
      '2000-01-03T09:00:00.000Z,Request,SHA256:Qm9vZXhhbXBsZXJlcXVlc3Rlcg,"rv-01a7c2-1, rv-01a7c2-2, rv-01a7c2-3",Annual revision of the purchasing procedures.',
      ...NODOS.map(
        (n) =>
          `2000-01-03T09:00:00.000Z,No attested author,—,${n},no authorship_attested event names this document`,
      ),
      "2000-01-03T09:20:00.000Z,Reviewed,SHA256:Qm9vZXhhbXBsZXJldmlld2VyMQ,rv-01a7c2-1,Checked against the supplier list.",
      "",
    ]);
  });

  it("un documento de la solicitud sin autoría atestiguada lo dice en su fila; una atestiguación sin autor, o de otro nodo, no cuenta", () => {
    const atestigua = (seq: number, payload: Record<string, unknown>) =>
      linea(
        seq,
        utf8(
          JSON.stringify({
            kind: "authorship_attested",
            at: "2000-01-02T12:00:00.000Z",
            actor: { principal: "operator:local" },
            payload,
          }),
        ),
      );
    const h = historiaDeSolicitud(
      [
        atestigua(10, { node_id: NODOS[0], author: "SHA256:autor", commit: "c" }),
        atestigua(11, { node_id: NODOS[1], commit: "c" }),
        atestigua(12, { node_id: "otro-nodo", author: "SHA256:x", commit: "c" }),
        ...eventos,
      ],
      "rq-01a7c2",
      T,
    );
    expect(
      h.filas.filter((f) => f.acto === T.history.noAttestedAuthor).map((f) => f.objeto),
    ).toEqual(NODOS.slice(1));
    // Cada documento de la solicitud sale una vez, con su autor o con su falta.
    const porNodo = h.filas.filter((f) => NODOS.includes(f.objeto));
    expect(porNodo.filter((f) => f.objeto === NODOS[0]).map((f) => f.acto)).toEqual([
      T.history.acts.authorship_attested,
    ]);
    // La fila de la falta va tras el evento que nombró el documento (la solicitud), no al final.
    expect(h.filas.findIndex((f) => f.acto === T.history.noAttestedAuthor)).toBe(
      h.filas.findIndex((f) => f.acto === T.history.acts.request) + 1,
    );
    expect(T.history.noAttestedAuthor).not.toBe("");
  });
});

describe("los PDF de una revisión", () => {
  const LEIDAS = deMetodo("kb/query.get")
    .filter((e) => "result" in e.response)
    .map((e) => ({ nombre: e.nombre, revision: leerConsultaRevision(e.response) }));
  const leida = (parte: string) => {
    const r = LEIDAS.find((x) => x.nombre.includes(parte))?.revision;
    if (r === undefined) throw new Error(`falta «${parte}» en query_get_revision.json`);
    return r;
  };
  const APROBADA = leida("annulled and replaced");
  const EN_VIGOR = leida("in force under signed_pdf");
  const adjunto = (kind: string, sha: string, anulado: boolean): Adjunto => ({
    kind,
    sha256: sha.repeat(64),
    size: 1,
    content_type: "application/pdf",
    url: "/u",
    annulled: anulado ? { at: "2000-01-01T00:00:00.000Z", by: "member:x", reason: "r" } : null,
  });

  it("el adjunto vigente de los ejemplos: el anulado no, el que lo sustituyó sí", () => {
    expect(APROBADA.attachments.map((a) => a.annulled === null)).toEqual([false, true]);
    expect(adjuntoVigente(APROBADA.attachments, "rendered_pdf")).toBe(APROBADA.attachments[1]);
    expect(adjuntoVigente(APROBADA.attachments, "signed_pdf")).toBeNull();
    expect(adjuntoVigente(EN_VIGOR.attachments, "signed_pdf")?.sha256).toBe(
      "5b7d9f1a3c5e7b9d1f3a5c7e9b1d3f5a7c9e1b3d5f7a9c1e3b5d7f9a1c3e5b7d",
    );
  });

  it("el más reciente de su tipo que no está anulado, aunque detrás venga otro anulado o de otro tipo", () => {
    const lista = [
      adjunto("rendered_pdf", "a", false),
      adjunto("rendered_pdf", "b", false),
      adjunto("rendered_pdf", "c", true),
      adjunto("signed_pdf", "d", false),
    ];
    expect(adjuntoVigente(lista, "rendered_pdf")?.sha256).toBe("b".repeat(64));
    expect(adjuntoVigente(lista, "signed_pdf")?.sha256).toBe("d".repeat(64));
    expect(adjuntoVigente([], "rendered_pdf")).toBeNull();
    expect(adjuntoVigente([adjunto("rendered_pdf", "a", true)], "rendered_pdf")).toBeNull();
  });

  it("adjuntoVigente es el último no anulado de su tipo, para cualquier lista", () => {
    const uno = fc
      .record({
        kind: fc.constantFrom("rendered_pdf", "signed_pdf", "controlled_copy"),
        sha: fc.constantFrom("0", "1", "2", "a", "b", "c"),
        anulado: fc.boolean(),
      })
      .map((x) => adjunto(x.kind, x.sha, x.anulado));
    fc.assert(
      fc.property(
        fc.array(uno, { maxLength: 8 }),
        fc.constantFrom("rendered_pdf", "signed_pdf"),
        (l, k) => {
          const vigentes = l.filter((a) => a.kind === k && a.annulled === null);
          expect(adjuntoVigente(l, k)).toBe(vigentes[vigentes.length - 1] ?? null);
        },
      ),
    );
  });

  it("la huella que se aprueba: la del PDF de la revisión vigente, o ninguna", () => {
    const vigente = "8f2e4d6c8a0b2d4f6e8a0c2e4f6a8b0d2f4e6a8c0b2d4f6e8a0c2e4f6a8b0d2f";
    expect(huellaParaAprobar(APROBADA)).toBe(vigente);
    expect(huellaParaAprobar(EN_VIGOR)).toBe(vigente);
    // Con el vigente anulado también, no queda ninguno: se aprueba sin huella.
    const todosAnulados = APROBADA.attachments.map((a) => ({
      ...a,
      annulled: { at: "2000-01-07T00:00:00.000Z", by: "member:requester", reason: "r" },
    }));
    expect(huellaParaAprobar({ attachments: todosAnulados })).toBeNull();
    // Un firmado no es el PDF de la revisión.
    expect(huellaParaAprobar({ attachments: [adjunto("signed_pdf", "e", false)] })).toBeNull();
    expect(textoAprobacion(vigente, T)).toBe(T.page.approvesPdf("8f2e4d6c8a0b…"));
    expect(textoAprobacion(null, T)).toBe(T.page.noPdfToApprove);
  });

  it("el tope de un PDF es el del servidor (10 MiB): hasta él se sube; vacío o más, no", () => {
    expect(MAX_PDF_BYTES).toBe(MAX_PDF);
    expect(MAX_PDF_BYTES).toBe(10 * 1024 * 1024);
    expect(errorDePdf(1, T)).toBeNull();
    expect(errorDePdf(MAX_PDF_BYTES, T)).toBeNull();
    expect(errorDePdf(MAX_PDF_BYTES + 1, T)).toBe(T.page.pdfTooBig);
    expect(errorDePdf(0, T)).toBe(T.page.pdfEmpty);
  });

  it("la fuente que se declara al adjuntar el PDF de la revisión: la suya en kb/review.status", () => {
    const e = ESTADOS_DOC[0]?.estado;
    if (e === undefined) throw new Error("sin status");
    const ej = deMetodo("kb/review.attach_rendered_pdf").find((x) => x.nombre === "attach");
    expect(fuenteDeRevision(e, "rv-01a7c2-1")).toBe(params(ej as Ejemplo)["source_sha256"]);
    expect(fuenteDeRevision(e, "rv-00a001-1")).toBe(
      "abcd1cc6bd944e751771a2a1e8d3218f44e709cd2b9475b29d1f2adec69aa1e2",
    );
    expect(fuenteDeRevision(e, "rv-otra")).toBeNull();
  });

  it("anular manda lo mismo que el ejemplo de MAE; sin motivo, nada", () => {
    for (const e of deMetodo("kb/review.annul_attachment")) {
      const p = params(e);
      const a = anulacionDe(
        p["kb_id"] as string,
        p["revision_id"] as string,
        p["kind"] as "rendered_pdf" | "signed_pdf",
        ` ${p["reason"] as string} `,
      );
      expect(a).toEqual(p);
      expect(
        peticionRevision("kb/review.annul_attachment", a as never, e.request["id"] as number),
      ).toEqual(e.request);
    }
    for (const t of ["", "  \n"]) expect(anulacionDe("kb", "rv", "signed_pdf", t)).toBeNull();
    expect(Object.keys(T.page.attachmentKinds).sort()).toEqual(["rendered_pdf", "signed_pdf"]);
    expect(Object.keys(T.page.attachmentActions).sort()).toEqual([
      "anular",
      "pdf_firmado",
      "pdf_revision",
    ]);
  });
});

describe("con forbid_self_approval no se ofrece hacerlo igual (MAE #1318)", () => {
  it("encendido: ni aprobar ni revisar; rechazar sigue con la regla suave", () => {
    const p = { forbid_self_approval: true };
    expect(excepcionPosible("aprobar", p)).toBe(false);
    expect(excepcionPosible("revisado", p)).toBe(false);
    expect(excepcionPosible("rechazar", p)).toBe(true);
  });
  it("apagado, sin el campo o sin política leída: se ofrece, como antes", () => {
    for (const p of [{ forbid_self_approval: false }, {}, null])
      for (const a of ["aprobar", "revisado", "rechazar"] as const)
        expect(excepcionPosible(a, p), `${a} ${JSON.stringify(p)}`).toBe(true);
  });
  it("lo que dice la negativa (MAE #1330), si lo dice: acknowledgeable booleano; otra cosa o nada, undefined", () => {
    expect(reconocibleSegunMae({ kind: "author_cannot_approve", acknowledgeable: true })).toBe(
      true,
    );
    expect(
      reconocibleSegunMae({
        kind: "author_cannot_approve",
        acknowledgeable: false,
        policy: "forbid_self_approval",
      }),
    ).toBe(false);
    for (const datos of [{ kind: "author_cannot_approve" }, { acknowledgeable: "false" }, {}])
      expect(reconocibleSegunMae(datos), JSON.stringify(datos)).toBeUndefined();
  });
  it("derogar: la negativa manda; si no lo dice, nunca la prohíbe forbid_self_approval (MAE no la ata a derogar, como a rechazar)", async () => {
    let lecturas = 0;
    const leer = (forbid_self_approval: boolean) => () => {
      lecturas++;
      return Promise.resolve({ forbid_self_approval });
    };
    expect(await seOfreceExcepcion({ acknowledgeable: false }, "derogar", leer(false))).toBe(false);
    expect(await seOfreceExcepcion({ acknowledgeable: true }, "derogar", leer(true))).toBe(true);
    expect(lecturas).toBe(0);
    expect(await seOfreceExcepcion({}, "derogar", leer(true))).toBe(true);
    expect(await seOfreceExcepcion({}, "derogar", leer(false))).toBe(true);
    expect(excepcionPosible("derogar", { forbid_self_approval: true })).toBe(true);
  });
  it("retirar no se reconoce nunca", () => {
    for (const p of [{ forbid_self_approval: true }, { forbid_self_approval: false }, null])
      expect(excepcionPosible("retirar", p)).toBe(false);
  });
});

describe("el bloqueo suave: actuar siendo autor, o sin autores conocidos (MAE PR-5)", () => {
  const aprobar: ActoPedido = {
    metodo: "kb/review.approve",
    params: { kb_id: "kb", revision_id: "rv-1", rendered_pdf_sha256: "a".repeat(64) },
  };
  it("solo las dos negativas que se pueden reconocer", () => {
    expect(esBloqueoSuave("author_cannot_approve")).toBe(true);
    expect(esBloqueoSuave("authors_unknown")).toBe(true);
    for (const k of ["agent_forbidden", "not_approver", "toString", "__proto__", "constructor", ""])
      expect(esBloqueoSuave(k), k).toBe(false);
    expect(Object.keys(T.page.blockWarnings).sort()).toEqual([
      "author_cannot_approve",
      "authors_unknown",
    ]);
  });

  it("conReconocimiento: el mismo acto, con lo reconocido y el motivo (sin blancos a los lados)", () => {
    expect(
      conReconocimiento(aprobar, new Set(["author_cannot_approve"]), "  solo estaba yo ", T),
    ).toEqual({
      ok: true,
      pedido: {
        metodo: "kb/review.approve",
        params: {
          ...aprobar.params,
          acknowledge_self_approval: true,
          override_reason: "solo estaba yo",
        },
      },
    });
    const ambos = conReconocimiento(
      aprobar,
      new Set(["author_cannot_approve", "authors_unknown"]),
      "m",
      T,
    );
    expect(ambos.ok && ambos.pedido.params).toMatchObject({
      acknowledge_self_approval: true,
      acknowledge_unknown_authors: true,
      override_reason: "m",
    });
    const rechazar: ActoPedido = {
      metodo: "kb/review.reject",
      params: { kb_id: "kb", request_id: "rq", revision_id: "rv-1", reason: "no" },
    };
    const r = conReconocimiento(rechazar, new Set(["authors_unknown"]), "m", T);
    // El motivo del rechazo no se toca: el de la excepción va aparte.
    expect(r.ok && r.pedido.params).toEqual({
      ...rechazar.params,
      acknowledge_unknown_authors: true,
      override_reason: "m",
    });
  });

  it("sin motivo, con uno de más de 2048 bytes, o al retirar: no se manda", () => {
    expect(conReconocimiento(aprobar, new Set(["authors_unknown"]), " \n ", T).ok).toBe(false);
    expect(conReconocimiento(aprobar, new Set(["authors_unknown"]), "ñ".repeat(1024), T).ok).toBe(
      true,
    );
    expect(
      conReconocimiento(aprobar, new Set(["authors_unknown"]), `${"ñ".repeat(1024)}a`, T).ok,
    ).toBe(false);
    const retirar: ActoPedido = {
      metodo: "kb/review.withdraw",
      params: { kb_id: "kb", request_id: "rq", reason: "ya no" },
    };
    expect(conReconocimiento(retirar, new Set(["author_cannot_approve"]), "m", T)).toEqual({
      ok: false,
      error: T.page.withdrawNeedsNoAck,
    });
    expect(conReconocimiento(aprobar, new Set(["authors_unknown"]), " ", T)).toEqual({
      ok: false,
      error: T.page.missingReason,
    });
    expect(
      conReconocimiento(aprobar, new Set(["authors_unknown"]), `${"ñ".repeat(1024)}a`, T),
    ).toEqual({ ok: false, error: T.page.overrideTooLong(2048) });
  });
});

describe("derogar", () => {
  const ahora = new Date("2027-01-22T09:00:00.123Z");
  it("con su motivo (sin los blancos de los extremos) y con efecto en el momento dado; sin motivo, nada", () => {
    expect(derogacionDe("kb", "n1", "  Comité del 3 de enero  ", ahora)).toEqual({
      metodo: "kb/review.derogate",
      params: {
        kb_id: "kb",
        node_id: "n1",
        effective_at: "2027-01-22T09:00:00.123Z",
        reason: "Comité del 3 de enero",
      },
    });
    expect(derogacionDe("kb", "n1", "   ", ahora)).toBeNull();
  });

  it("el bloqueo suave: reconocido y con el motivo de la excepción, sin tocar lo demás", () => {
    const pedido = derogacionDe("kb", "n1", "r", ahora);
    if (pedido === null) throw new Error("sin pedido");
    expect(conReconocimiento(pedido, new Set(["authors_unknown"] as const), " x ", T)).toEqual({
      ok: true,
      pedido: {
        metodo: "kb/review.derogate",
        params: { ...pedido.params, acknowledge_unknown_authors: true, override_reason: "x" },
      },
    });
  });

  it("en la historia: la derogación, con su motivo y su efecto", () => {
    const ev = {
      kind: "derogate",
      at: "2027-01-22T09:00:01.000Z",
      actor: { principal: "SHA256:aprobador" },
      payload: {
        node_id: "1d0c4a2e-6b7f-4e18-9a3c-2f5d6e7a8b91",
        revision_id: "rv-01a7c2-1",
        effective_at: "2027-01-22T09:00:00.123Z",
        reason: "Comité del 3 de enero",
        override: null,
      },
    };
    const eventos: EventoExportado[] = bien("kb/review.events").flatMap(
      (e) => leerRespuesta("kb/review.events", e.response).events,
    );
    const linea: EventoExportado = {
      type: "event",
      seq: 50,
      prev_hash: "0".repeat(64),
      canonical: btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(ev)))),
      entry_hash: "0".repeat(64),
      sig: "",
    };
    const fila = historiaDeSolicitud([...eventos, linea], "rq-01a7c2", T).filas.at(-1);
    expect(fila).toEqual({
      seq: 50,
      hora: "2027-01-22T09:00:01.000Z",
      acto: T.history.acts.derogate,
      quien: "SHA256:aprobador",
      objeto: "rv-01a7c2-1",
      detalle: `Comité del 3 de enero — ${T.history.effective("2027-01-22T09:00:00.123Z")}`,
    });
  });
});

describe("leer lo que se aprueba", () => {
  const leida = bien("kb/query.get").find((e) => "revision" in params(e)) as Ejemplo;
  const bruta = leida.response;
  const resultado = bruta["result"] as Obj;
  const revision = (resultado["revision"] as Obj)["revision_id"] as string;

  it("el título es el congelado de la revisión pedida; otra revisión u otra forma, no vale", () => {
    expect(leerTituloDeRevision(bruta, revision)).toBe("Purchasing");
    expect(() => leerTituloDeRevision(bruta, "rv-otra")).toThrow(FormaInvalida);
    expect(() =>
      leerTituloDeRevision({ ...bruta, result: { ...resultado, title: 7 } }, revision),
    ).toThrow(FormaInvalida);
  });

  it("el enlace a una revisión es siempre el de su nodo, con la consulta y ?revision=", () => {
    expect(enlaceDeRevision(leerParametros("k1", ""), "n1", "rv-1")).toBe(
      "/_/editor/k1/nodo/n1?revision=rv-1",
    );
    expect(enlaceDeRevision(leerParametros("k1", "?editor=editor-b"), "floor-model", "r&1")).toBe(
      "/_/editor/k1/nodo/floor-model?editor=editor-b&revision=r%261",
    );
  });
});

describe("poner en vigor", () => {
  const ahora = new Date("2026-03-10T12:00:00.000Z");
  const base = PENDIENTES[0];
  const aprobada = {
    state: "approved" as const,
    revisions: (base?.revisions ?? []).map((r) => ({ ...r, state: "approved" as const })),
  };

  it("solo puede esperarla una solicitud abierta con toda revisión aprobada", () => {
    expect(todoAprobado(aprobada)).toBe(true);
    expect(base === undefined || todoAprobado(base)).toBe(false);
    expect(todoAprobado({ ...aprobada, state: "in_force" })).toBe(false);
    expect(todoAprobado({ state: "approved", revisions: [] })).toBe(false);
  });

  it("el documento tiene que esperar ese acto, en esa solicitud", () => {
    const approved = {
      request_id: "rq-1",
      revision_id: "rv-1",
      rev: 1,
      approved_at: "2000-01-01T00:00:00.000Z",
      waiting_for: "enter_into_force" as const,
    };
    expect(esperaEntradaEnVigor({ approved }, "rq-1")).toBe(true);
    expect(esperaEntradaEnVigor({ approved }, "rq-2")).toBe(false);
    expect(
      esperaEntradaEnVigor({ approved: { ...approved, waiting_for: "signed_pdf" } }, "rq-1"),
    ).toBe(false);
    expect(esperaEntradaEnVigor({ approved: null }, "rq-1")).toBe(false);
  });

  it("el acto es de la solicitud entera, y admite el bloqueo suave salvo si la KB lo prohíbe", () => {
    const pedido = actoDe("publicar", "k1", "rq-1", null, "", null, ahora);
    expect(pedido).toEqual({
      metodo: "kb/review.enter_into_force",
      params: { kb_id: "k1", request_id: "rq-1", effective_at: ahora.toISOString() },
    });
    // Con efecto ahora, nunca otra fecha: lo escrito no cuenta (no hay fecha que escribir).
    expect(actoDe("publicar", "k1", "rq-1", null, "2026-03-01", null, ahora)).toEqual(pedido);
    expect(excepcionPosible("publicar", { forbid_self_approval: true })).toBe(false);
    if (pedido === null) return;
    const r = conReconocimiento(pedido, new Set(["author_cannot_approve"]), "urgente", T);
    expect(r.ok && r.pedido.params).toMatchObject({
      acknowledge_self_approval: true,
      override_reason: "urgente",
    });
  });
});

describe("el código de un documento", () => {
  it("la forma del ejemplo de MAE (PRO-2), con un prefijo de la KB", () => {
    const ejemplo = params(bien("kb/review.set_code")[0] as Ejemplo);
    expect(codigoDe("k1", "n1", `  ${String(ejemplo["doc_code"])} `, ["PRO", "IT"])).toEqual({
      kb_id: "k1",
      node_id: "n1",
      doc_code: "PRO-2",
    });
    for (const malo of ["", "PRO", "PRO-", "PRO 2", "XX-2", "pro-2", "PRO-2a"])
      expect(codigoValido(malo, ["PRO", "IT"]), malo).toBeNull();
    expect(codigoValido("XX-2", [])).toBe("XX-2");
    expect(codigoDe("k1", "n1", "PRO", ["PRO"])).toBeNull();
  });
});

describe("los textos nuevos, en los dos idiomas", () => {
  it("ninguno vacío ni sin traducir", () => {
    const de = (l: "es" | "en"): string[] => {
      const p = REVISION_TEXT[l].page;
      const v = PUBLISHED_TEXT[l].page;
      return [
        p.actions.publicar,
        p.readRevision,
        p.enterIntoForceNote,
        p.setCode,
        p.codeLabel,
        p.codeHelp("PRO"),
        p.badCode,
        v.frozen("rv-1"),
        v.toWorkingCopy,
      ];
    };
    const es = de("es");
    de("en").forEach((t, i) => {
      expect(t).not.toBe("");
      expect(es[i]).not.toBe("");
      expect(t).not.toBe(es[i]);
    });
  });
});
