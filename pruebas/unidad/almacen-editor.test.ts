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
  ACCIONES_ADJUNTO,
  actoDe,
  adjuntoVigente,
  anulacionDe,
  errorDePdf,
  fuenteDeRevision,
  huellaParaAprobar,
  MAX_PDF_BYTES,
  textoAprobacion,
  TIPOS_ADJUNTO,
  CAPACIDADES,
  ETIQUETAS_CONDICION,
  huellaCorta,
  motivoValido,
  pedidoDeConjunto,
  MAX_MOTIVO_BYTES,
  MAX_NODOS_CONJUNTO,
  MAX_NOMBRE_CONJUNTO_BYTES,
  TEXTOS_ERROR,
  TEXTOS_HTTP,
  textoDeError,
  unirPendientes,
  vistaEstado,
  vistaSolicitud,
  type Accion,
  AVISOS_BLOQUEO,
  conReconocimiento,
  esBloqueoSuave,
  type ActoPedido,
  marcaDeExcepcion,
} from "../../src/editor/almacen.ts";
import {
  condicionDe,
  condicionDelDocumento,
  ErrorRevision,
  errorDe,
  ESTADOS,
  FormaInvalida,
  leerConsultaRevision,
  leerRespuesta,
  METODOS_REVISION,
  peticionRevision,
  TIPO_DESCONOCIDO,
  TIPOS_ERROR,
  type Adjunto,
  type MetodoRevision,
  type Politica,
  type Solicitud,
} from "../../src/editor/revisiones.ts";
import {
  campoCsv,
  csv,
  csvHistoria,
  csvListaMaestra,
  filasListaMaestra,
  historiaDeSolicitud,
  nombreCsv,
  unirEnVigor,
} from "../../src/editor/almacen.ts";
import type { EventoExportado, FilaEnVigor } from "../../src/editor/revisiones.ts";
import { enlaceRevision, leerParametros } from "../../src/editor/parametros.ts";
import { MAX_PDF } from "../../src/servicio/bff/pasarela-revisiones.ts";
import { ejemplosRpc, type Ejemplo } from "../comun/datos-revisiones.ts";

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
const POLITICA: Politica = leerRespuesta(
  "kb/review.set_policy",
  bien("kb/review.set_policy")[0]?.response,
).policy;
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
      const v = vistaSolicitud(s, null);
      expect(v.request_id).toBe(s.request_id);
      expect(v.conjunto).toBe(s.set_name);
      expect(v.motivo).toBe(s.reason);
      expect(v.filas.map((f) => f.revision_id)).toEqual(s.revisions.map((r) => r.revision_id));
      for (const [i, r] of s.revisions.entries()) {
        const f = v.filas[i];
        expect(f?.codigo).toBe(r.doc_code);
        expect(f?.node_id).toBe(r.node_id);
        expect(f?.condicion).toBe(condicionDe(r));
        expect(f?.etiqueta).toBe(ETIQUETAS_CONDICION[condicionDe(r)]);
        expect(f?.espera).toHaveLength(
          s.waiting_for.filter((e) => e.revision_id === r.revision_id).length,
        );
      }
    }
  });

  it("el ejemplo de MAE, entero: qué muestra y qué ofrece", () => {
    const s = PENDIENTES.find((x) => x.request_id === "rq-01a7c2");
    if (s === undefined) throw new Error("falta rq-01a7c2 en pending.json");
    expect(vistaSolicitud(s, null)).toEqual({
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
          etiqueta: "Aprobada",
          espera: [],
          acciones: [],
          adjuntos: ["pdf_firmado", "anular"],
        },
        {
          revision_id: "rv-01a7c2-2",
          node_id: "2e1d5b3f-7c80-4f29-8b4d-3a6e7f8b9ca2",
          codigo: "PRO-2",
          condicion: "en_revision",
          etiqueta: "En revisión",
          espera: ["aprobar: quality-approvers"],
          acciones: ["aprobar", "rechazar"],
          adjuntos: ["pdf_revision", "anular"],
        },
        {
          revision_id: "rv-01a7c2-3",
          node_id: "3f2e6c40-8d91-4a3a-9c5e-4b7f8a9cadb3",
          codigo: "PRO-3",
          condicion: "en_revision",
          etiqueta: "En revisión",
          espera: ["aprobar: quality-approvers"],
          acciones: ["aprobar", "rechazar"],
          adjuntos: ["pdf_revision", "anular"],
        },
      ],
      espera: [],
      acciones: ["retirar"],
    });
  });

  it("«Revisado» solo con una política que pide el acto reviewed", () => {
    expect(POLITICA.required_acts).toContain("reviewed");
    for (const s of PENDIENTES) {
      const con = vistaSolicitud(s, POLITICA);
      const sinRevisado = vistaSolicitud(s, { ...POLITICA, required_acts: ["approved"] });
      const sinPolitica = vistaSolicitud(s, null);
      for (const [i, r] of s.revisions.entries()) {
        expect(con.filas[i]?.acciones.includes("revisado")).toBe(r.state === "in_review");
        expect(sinRevisado.filas[i]?.acciones).not.toContain("revisado");
        expect(sinPolitica.filas[i]?.acciones).not.toContain("revisado");
      }
    }
  });

  it("qué se ofrece depende solo de los estados y de required_acts", () => {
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
      actos: fc.subarray(["reviewed", "approved", "otro"]),
      conPolitica: fc.boolean(),
    });
    fc.assert(
      fc.property(solicitud, ({ estado: e, revisiones, quien, actos, conPolitica }) => {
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
          waiting_for: [],
        };
        const v = vistaSolicitud(s, conPolitica ? { ...POLITICA, required_acts: actos } : null);
        const revisado = conPolitica && actos.includes("reviewed");
        for (const [i, st] of revisiones.entries()) {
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
        expect(v.acciones).toEqual(e === "in_review" || e === "approved" ? ["retirar"] : []);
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
      null,
    );
    // Todos los que pueden, con «o»; sin la lista, el de siempre.
    expect(v.filas[0]?.espera).toEqual(["revisar: Calidad", "aprobar: SHA256:abc o Dirección"]);
    expect(v.espera).toEqual(["publish: dirección"]);
    expect([...CAPACIDADES.keys()].sort()).toEqual(["approve", "review"]);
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

describe("la tira del estado de un documento", () => {
  it("en vigor, con otra revisión en revisión: código, condición, espera y la revisión en vigor", () => {
    const e = ESTADOS_DOC.find(
      (x) => x.nombre === "in force, with a newer draft in review",
    )?.estado;
    if (e === undefined) throw new Error("falta el ejemplo de status");
    const h = "f7c6988ef6a00e55746c4e675557f9bc0690b0f87e613103a618a6b0c348e486";
    expect(vistaEstado(e)).toEqual({
      codigo: "PRO-1",
      condicion: condicionDelDocumento(e),
      etiqueta: ETIQUETAS_CONDICION[condicionDelDocumento(e)],
      esperaAprobada: null,
      esperaRevision: ["aprobar: quality-approvers"],
      enVigor: { rev: 0, desde: "2000-01-01T00:00:00.000Z", pdfCorto: "f7c6988ef6a0…", pdf: h },
      subirPdf: false,
    });
  });

  it("aprobada que espera su PDF firmado: lo dice y ofrece subirlo", () => {
    const e = ESTADOS_DOC.find((x) => x.estado.approved?.waiting_for === "signed_pdf")?.estado;
    if (e === undefined) throw new Error("falta el ejemplo de status con signed_pdf");
    const v = vistaEstado(e);
    expect(v.esperaAprobada).toBe("a su PDF firmado");
    expect(v.subirPdf).toBe(true);
  });

  it("«Subir el PDF firmado» solo cuando la aprobada espera su PDF", () => {
    for (const { estado: e } of ESTADOS_DOC)
      for (const w of ["set", "signed_pdf", "enter_into_force"] as const) {
        const base = e.approved ?? {
          request_id: "rq",
          revision_id: "rv",
          rev: 1,
          approved_at: "2000-01-01T00:00:00.000Z",
          waiting_for: w,
        };
        const v = vistaEstado({ ...e, approved: { ...base, waiting_for: w } });
        expect(v.subirPdf).toBe(w === "signed_pdf");
        expect(v.esperaAprobada).toBe(
          {
            set: "a que se apruebe el resto del conjunto",
            signed_pdf: "a su PDF firmado",
            enter_into_force: "a su entrada en vigor",
          }[w],
        );
        expect(vistaEstado({ ...e, approved: null }).subirPdf).toBe(false);
      }
  });

  it("sin revisión en vigor, ni huella; una en vigor sin PDF, sin huella", () => {
    const e = ESTADOS_DOC[0]?.estado;
    if (e === undefined) throw new Error("sin ejemplos de status");
    expect(vistaEstado({ ...e, in_force: null }).enVigor).toBeNull();
    const sinPdf = e.in_force && { ...e.in_force, signed_pdf_sha256: null };
    expect(vistaEstado({ ...e, in_force: sinPdf }).enVigor).toMatchObject({
      pdfCorto: null,
      pdf: null,
    });
    expect(huellaCorta("abc")).toBe("abc");
  });

  it("cada condición tiene su texto, y ninguno se repite", () => {
    const textos = Object.values(ETIQUETAS_CONDICION);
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
      error: "Falta el motivo.",
    });
    expect(pedidoDeConjunto("kb", [{ node_id: "n", version: "v" }], "x", " \n ").ok).toBe(false);
  });

  it("sin nodos, con uno repetido o sin versión, no se pide", () => {
    expect(pedidoDeConjunto("kb", [], "", "m").ok).toBe(false);
    const n = { node_id: "n", version: "v" };
    expect(pedidoDeConjunto("kb", [n, { ...n, version: "w" }], "", "m").ok).toBe(false);
    expect(pedidoDeConjunto("kb", [{ node_id: "n", version: "" }], "", "m").ok).toBe(false);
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
    expect([...TIPOS_ERROR].filter((k) => !TEXTOS_ERROR.has(k))).toEqual([]);
    expect([...TEXTOS_ERROR.keys()].filter((k) => !TIPOS_ERROR.has(k))).toEqual([]);
    for (const t of TEXTOS_ERROR.values()) expect(t.trim()).not.toBe("");
  });

  it("cada negativa de los ejemplos sale con su texto y su kind", () => {
    const nuestros = METODOS_REVISION as readonly string[];
    let n = 0;
    for (const e of EJEMPLOS) {
      if (!nuestros.includes(e.method) || !("error" in e.response)) continue;
      const err = errorDe(e.method, e.response["error"]);
      const t = textoDeError(err);
      expect(t.codigo).toBe(err.kind);
      expect(t.texto).toBe(TEXTOS_ERROR.get(err.kind));
      n++;
    }
    expect(n).toBeGreaterThan(10);
  });

  it("un kind desconocido, con un texto genérico que lo nombra", () => {
    for (const k of ["otro_kind_nuevo", TIPO_DESCONOCIDO, "http_418"]) {
      const t = textoDeError(new ErrorRevision("kb/review.approve", k));
      expect(t.codigo).toBe(k);
      expect(t.texto).toContain(k);
    }
  });

  it("las negativas del servidor, la forma inválida y un fallo de la red", () => {
    for (const [k, texto] of TEXTOS_HTTP)
      expect(textoDeError(new ErrorRevision("m", k, { estado: 401 }))).toEqual({
        texto,
        codigo: k,
      });
    expect(textoDeError(new FormaInvalida("kb/review.pending.result.requests"))).toEqual({
      texto: "La respuesta del demonio no tiene la forma esperada.",
      codigo: "kb/review.pending.result.requests",
    });
    expect(textoDeError(new TypeError("Failed to fetch")).codigo).toBe("Failed to fetch");
  });
});

describe("el enlace a la página", () => {
  it("lleva el editor y la KB, codificados, a revision.html de la misma carpeta", () => {
    const p = leerParametros("?editor=editor-b&kb=una%20kb%26x");
    const u = new URL(enlaceRevision(p), "http://h/src/editor/indice.html");
    expect(u.pathname).toBe("/src/editor/revision.html");
    expect(Object.fromEntries(u.searchParams)).toEqual({ editor: "editor-b", kb: "una kb&x" });
  });
});

describe("la lista maestra", () => {
  const filas: FilaEnVigor[] = bien("kb/review.in_force").flatMap(
    (e) => leerRespuesta("kb/review.in_force", e.response).rows,
  );

  it("una fila por documento: su estado, quién aprobó (la importada, marcada) y su registro", () => {
    expect(filas).toHaveLength(3);
    const v = filasListaMaestra(filas);
    expect(v[0]).toEqual({
      node_id: "3f2e6c40-8d91-4a3a-9c5e-4b7f8a9cadb3",
      revision_id: "rv-01a7c2-3",
      codigo: "IT-3",
      titulo: "Receiving goods",
      rev: "2",
      estado: "En vigor",
      desde: "2000-01-05T08:00:00.000Z",
      aprobadoPor: "Approver",
      registro: "acto en el sistema",
      huella: "—",
    });
    expect(v[1]).toMatchObject({
      codigo: "PRO-1",
      rev: "0",
      aprobadoPor: "Example Approver (importada)",
      registro: "PDF firmado",
      huella: "f7c6988ef6a00e55746c4e675557f9bc0690b0f87e613103a618a6b0c348e486",
    });
    expect(v.map((f) => f.codigo)).toEqual(["IT-3", "PRO-1", "PRO-2"]);
  });

  it("sin código ni aprobador: «sin código» y «—»", () => {
    const [f] = filas;
    if (f === undefined) throw new Error("falta la fila");
    const [v] = filasListaMaestra([{ ...f, code: null, approver: null, imported: true }]);
    expect(v).toMatchObject({ codigo: "sin código", aprobadoPor: "— (importada)" });
  });

  it("el CSV: la cabecera en castellano y una línea por documento, con CRLF", () => {
    const t = csvListaMaestra(filasListaMaestra(filas));
    expect(t.split("\r\n")).toEqual([
      "Código,Título,Revisión,Estado,En vigor desde,Aprobado por,Registro de aprobación,Huella del PDF firmado (SHA-256)",
      "IT-3,Receiving goods,2,En vigor,2000-01-05T08:00:00.000Z,Approver,acto en el sistema,—",
      "PRO-1,Purchasing,0,En vigor,2000-01-01T00:00:00.000Z,Example Approver (importada),PDF firmado,f7c6988ef6a00e55746c4e675557f9bc0690b0f87e613103a618a6b0c348e486",
      "PRO-2,Supplier evaluation,1,En vigor,2000-01-05T08:00:00.000Z,Approver,acto en el sistema,—",
      "",
    ]);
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

  it("los eventos de la solicitud, en el orden de la cadena: el suyo y el acto sobre una revisión", () => {
    expect(eventos.map((e) => e.seq)).toEqual([1, 2, 3, 4]);
    const h = historiaDeSolicitud([...eventos].reverse(), "rq-01a7c2");
    expect(h).toEqual({
      omitidos: 0,
      filas: [
        {
          seq: 3,
          hora: "2000-01-03T09:00:00.000Z",
          acto: "Solicitud",
          quien: "SHA256:Qm9vZXhhbXBsZXJlcXVlc3Rlcg",
          objeto: "rv-01a7c2-1, rv-01a7c2-2, rv-01a7c2-3",
          detalle: "Annual revision of the purchasing procedures.",
        },
        {
          seq: 4,
          hora: "2000-01-03T09:20:00.000Z",
          acto: "Revisado",
          quien: "SHA256:Qm9vZXhhbXBsZXJldmlld2VyMQ",
          objeto: "rv-01a7c2-1",
          detalle: "Checked against the supplier list.",
        },
      ],
    });
  });

  it("otra solicitud: nada (ni la importación ni el cambio de política)", () => {
    expect(historiaDeSolicitud(eventos, "rq-otra")).toEqual({ filas: [], omitidos: 0 });
  });

  it("una línea que no se puede leer no se muestra, y se cuenta", () => {
    const malas: EventoExportado[] = [
      { ...linea(5, utf8("")), canonical: "no es base64!" },
      linea(6, utf8("no es JSON")),
      linea(7, utf8('["un", "array"]')),
      linea(8, new Uint8Array([0x7b, 0xff, 0x7d])),
      linea(9, utf8('{"kind":"act","payload":{"request_id":"rq-01a7c2"}}')),
    ];
    const h = historiaDeSolicitud([...malas, ...eventos], "rq-01a7c2");
    expect(h.omitidos).toBe(5);
    expect(h.filas.map((f) => f.seq)).toEqual([3, 4]);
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
    );
    expect(h.filas.slice(2)).toEqual([
      {
        seq: 5,
        hora: "2000-01-06T09:00:00.000Z",
        acto: "Aprobación (autoaprobación)",
        quien: "member:approver",
        objeto: "rv-01a7c2-1",
        detalle: "Solo estaba yo",
      },
      {
        seq: 6,
        hora: "2000-01-06T10:00:00.000Z",
        acto: "Rechazo (autores no establecidos)",
        quien: "member:approver",
        objeto: "rv-01a7c2-2",
        detalle: "Falta el anexo — Sembrado sin autor",
      },
      {
        seq: 7,
        hora: "2000-01-02T12:00:00.000Z",
        acto: "Autoría atestiguada por el operador",
        quien: "operator:local",
        objeto: "1d0c4a2e-6b7f-4e18-9a3c-2f5d6e7a8b91",
        detalle: "autor SHA256:autor, commit 4f1c2a9d",
      },
    ]);
    expect(marcaDeExcepcion(null)).toBe("");
    expect(marcaDeExcepcion({ self_approval: [], unknown_authors: [], reason: "r" })).toBe("");
  });

  it("el CSV de la historia: la cabecera y una línea por evento", () => {
    const t = csvHistoria(historiaDeSolicitud(eventos, "rq-01a7c2").filas);
    expect(t.split("\r\n")).toEqual([
      "Hora (UTC),Acto,Quién,Revisión u objeto,Detalle",
      '2000-01-03T09:00:00.000Z,Solicitud,SHA256:Qm9vZXhhbXBsZXJlcXVlc3Rlcg,"rv-01a7c2-1, rv-01a7c2-2, rv-01a7c2-3",Annual revision of the purchasing procedures.',
      "2000-01-03T09:20:00.000Z,Revisado,SHA256:Qm9vZXhhbXBsZXJldmlld2VyMQ,rv-01a7c2-1,Checked against the supplier list.",
      "",
    ]);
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
    expect(textoAprobacion(vigente)).toBe("Se aprueba el PDF 8f2e4d6c8a0b…");
    expect(textoAprobacion(null)).toBe("La revisión no tiene PDF adjunto: se aprueba sin él.");
  });

  it("el tope de un PDF es el del servidor (10 MiB): hasta él se sube; vacío o más, no", () => {
    expect(MAX_PDF_BYTES).toBe(MAX_PDF);
    expect(MAX_PDF_BYTES).toBe(10 * 1024 * 1024);
    expect(errorDePdf(1)).toBeNull();
    expect(errorDePdf(MAX_PDF_BYTES)).toBeNull();
    expect(errorDePdf(MAX_PDF_BYTES + 1)).toBe("El PDF pasa de 10 MiB: no se sube.");
    expect(errorDePdf(0)).toBe("El fichero está vacío.");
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
    expect(Object.keys(TIPOS_ADJUNTO).sort()).toEqual(["rendered_pdf", "signed_pdf"]);
    expect(Object.values(ACCIONES_ADJUNTO)).toEqual([
      "Adjuntar el PDF de la revisión",
      "Subir el PDF firmado",
      "Anular un adjunto",
    ]);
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
    expect(Object.keys(AVISOS_BLOQUEO).sort()).toEqual([
      "author_cannot_approve",
      "authors_unknown",
    ]);
  });

  it("conReconocimiento: el mismo acto, con lo reconocido y el motivo (sin blancos a los lados)", () => {
    expect(
      conReconocimiento(aprobar, new Set(["author_cannot_approve"]), "  solo estaba yo "),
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
    const r = conReconocimiento(rechazar, new Set(["authors_unknown"]), "m");
    // El motivo del rechazo no se toca: el de la excepción va aparte.
    expect(r.ok && r.pedido.params).toEqual({
      ...rechazar.params,
      acknowledge_unknown_authors: true,
      override_reason: "m",
    });
  });

  it("sin motivo, con uno de más de 2048 bytes, o al retirar: no se manda", () => {
    expect(conReconocimiento(aprobar, new Set(["authors_unknown"]), " \n ").ok).toBe(false);
    expect(conReconocimiento(aprobar, new Set(["authors_unknown"]), "ñ".repeat(1024)).ok).toBe(
      true,
    );
    expect(
      conReconocimiento(aprobar, new Set(["authors_unknown"]), `${"ñ".repeat(1024)}a`).ok,
    ).toBe(false);
    const retirar: ActoPedido = {
      metodo: "kb/review.withdraw",
      params: { kb_id: "kb", request_id: "rq", reason: "ya no" },
    };
    expect(conReconocimiento(retirar, new Set(["author_cannot_approve"]), "m").ok).toBe(false);
  });
});
