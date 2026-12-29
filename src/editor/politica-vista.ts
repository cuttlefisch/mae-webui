// SPDX-License-Identifier: GPL-3.0-or-later
// La política de revisión de la KB en la página de las revisiones (la sección #seccion-politica de la
// plantilla t-revisiones), solo para su propietario: la declaración de permisos (quién revisa, quién
// aprueba y las opciones), su CSV (siempre en español) y su impresión, y el cambio de la política.
//
// Se lee con kb/review.policy (cualquier miembro; no es un acto, ni el demonio ni este servidor lo
// registran; antes, con kb/review.set_policy y solo kb_id, que el servidor registraba como un acto).
// Si dice que quien mira no es miembro (not_member, igual que una KB que no existe), la sección no se
// muestra: no es un error. Cualquier otra negativa, como las demás de la página. El cambio, solo si la
// respuesta dice que quien mira puede (you.may_set_policy) y la KB es de una persona: la de una KB del
// propio demonio la pone el operador (owner_kind "daemon"), y aquí solo se lee.
//
// El cambio: el formulario, los cambios que lleva (antes → después) a confirmar, y solo lo que cambió
// con su motivo (politica-revision.ts). Después se pinta la política que contesta el demonio, con el
// evento que lo registra. Todo con textContent: nada de lo que contesta el demonio se lee como marcado.
import { MAX_MOTIVO_BYTES, nombreCsv } from "./almacen.ts";
import {
  changeText,
  declarationCsv,
  declarationRows,
  draftOf,
  hidesPolicy,
  NEW_ROW_KINDS,
  policyChanges,
  policyRequest,
  type PerformerKind,
  type PerformerRow,
  type PolicyDraft,
  mayChangePolicy,
} from "./politica-revision.ts";
import {
  llamarRevision,
  type Pedir,
  type Politica,
  type RegistroAprobacion,
} from "./revisiones.ts";
import {
  buscarEn,
  cabecera,
  CSV_TEXT,
  descargarCsv,
  elemento,
  mostrarError,
  textosDe,
  type OpcionesRevision,
} from "./revision-vista.ts";
import { UNSENT_TEXT_ATTR } from "./texto-sin-mandar.ts";

/** La clase de <body> mientras se imprime la declaración de permisos (estilos.css: solo su tabla). */
const CLASE_IMPRIMIR_POLITICA = "imprimir-politica";

/** Los interruptores que se cambian desde aquí, con su texto. */
type Interruptor =
  | "review_enabled"
  | "reviewed_required"
  | "in_force_on_approval"
  | "approval_requires_rendered_pdf";

/**
 * Monta la sección de la política, oculta: `show(true)` la enseña (al propietario, papel-kb.ts) con
 * su botón «Ver», y solo al pulsarlo se lee (kb/review.policy).
 */
export function montarPolitica(
  raiz: HTMLElement,
  op: Omit<OpcionesRevision, "politica">,
): { show(si: boolean): void; desmontar(): void } {
  const pedir: Pedir = op.pedir ?? ((u, i) => fetch(u, i));
  const t = textosDe(op);
  const tp = t.policy;
  const buscar = (sel: string): HTMLElement => buscarEn(raiz, sel);
  const seccion = buscar("#seccion-politica");
  const tabla = buscar("#politica") as HTMLTableElement;
  const elVer = buscar("#politica-ver") as HTMLButtonElement;
  const elCambiar = buscar("#politica-cambiar") as HTMLButtonElement;
  const elCsv = buscar("#politica-csv") as HTMLButtonElement;
  const elImprimir = buscar("#politica-imprimir") as HTMLButtonElement;
  const elEstado = buscar("#politica-estado");
  const elError = buscar("#politica-error");
  const form = buscar("#politica-form");
  cabecera(tabla, tp.columns);
  const h = raiz.querySelector("#h-politica");
  if (h !== null) h.textContent = tp.heading;
  elVer.textContent = tp.show;
  elCambiar.textContent = tp.change;
  elCsv.textContent = t.inForce.downloadCsv;
  elCsv.setAttribute("aria-label", tp.downloadCsvLabel);
  elImprimir.textContent = t.inForce.print;
  elImprimir.setAttribute("aria-label", tp.printLabel);

  /** La política leída (o la que contestó el último cambio): sobre ella se calcula lo que cambia. */
  let politica: Politica | null = null;
  /** Si quien mira puede cambiarla (la última lectura: you.may_set_policy, y la KB es de una persona). */
  let puedeCambiar = false;
  /**
   * Cuántas veces se ha ocultado la sección: una lectura o un cambio que contesta después de ocultarla
   * (el papel cambió, o la ruta) no la vuelve a enseñar ni pinta nada.
   */
  let ocultada = 0;

  function pintar(): void {
    const p = politica;
    const conPolitica = p !== null;
    tabla.hidden = !conPolitica;
    for (const b of [elCsv, elImprimir]) b.hidden = !conPolitica;
    elCambiar.hidden = !conPolitica || !puedeCambiar;
    tabla.tBodies[0]?.replaceChildren(
      ...(p === null ? [] : declarationRows(op.kb, p, t)).map((fila) => {
        const tr = elemento("tr");
        tr.append(...fila.map((c) => elemento("td", c)));
        return tr;
      }),
    );
  }

  async function cargar(): Promise<void> {
    const esta = ocultada;
    elError.replaceChildren();
    elVer.disabled = true;
    try {
      const r = await llamarRevision("kb/review.policy", { kb_id: op.kb }, pedir);
      if (esta !== ocultada) return;
      politica = r.policy;
      puedeCambiar = mayChangePolicy(r);
      seccion.hidden = false;
      pintar();
    } catch (e) {
      if (esta !== ocultada) return;
      politica = null;
      puedeCambiar = false;
      pintar();
      if (hidesPolicy(e)) {
        seccion.hidden = true;
      } else {
        seccion.hidden = false;
        mostrarError(elError, e, t, op.contacto?.());
      }
    } finally {
      elVer.disabled = false;
      seccion.dataset["listo"] = "1";
    }
  }

  function cerrarFormulario(): void {
    form.hidden = true;
    form.replaceChildren();
    elCambiar.disabled = false;
  }

  /** Una casilla con su etiqueta. */
  function casilla(
    id: string,
    texto: string,
    marcada: boolean,
  ): [HTMLLabelElement, HTMLInputElement] {
    const c = elemento("input");
    c.type = "checkbox";
    c.id = id;
    c.checked = marcada;
    const l = elemento("label");
    l.htmlFor = id;
    l.append(c, " ", texto);
    return [l, c];
  }

  /** Una lista de ejecutores que se edita: sus filas (tipo y valor) y «Añadir». */
  function listaEjecutores(
    nombre: "reviewers" | "approvers",
    filas: readonly PerformerRow[],
    anadir: string,
  ): { el: HTMLFieldSetElement; filas: () => PerformerRow[] } {
    const fs = elemento("fieldset");
    fs.id = `politica-${nombre}`;
    const leyenda = elemento("legend", tp.fields[nombre]);
    const lista = elemento("div");
    lista.className = "politica-filas";
    const controles: { tipo: HTMLSelectElement; valor: HTMLInputElement }[] = [];
    let n = 0;
    const fila = (r: PerformerRow): void => {
      const i = n++;
      const div = elemento("div");
      div.className = "politica-fila";
      const tipo = elemento("select");
      tipo.id = `politica-${nombre}-tipo-${String(i)}`;
      tipo.setAttribute("aria-label", tp.kind);
      const tipos: PerformerKind[] = NEW_ROW_KINDS.includes(r.kind)
        ? [...NEW_ROW_KINDS]
        : [...NEW_ROW_KINDS, r.kind];
      for (const k of tipos) {
        const o = elemento("option", tp.performerKinds[k]);
        o.value = k;
        tipo.append(o);
      }
      tipo.value = r.kind;
      const valor = elemento("input");
      valor.type = "text";
      valor.id = `politica-${nombre}-valor-${String(i)}`;
      valor.autocomplete = "off";
      valor.value = r.value;
      // Lo que ya está en la política no es texto sin mandar; lo que se cambie, sí (hasta Guardar).
      valor.defaultValue = r.value;
      valor.setAttribute(UNSENT_TEXT_ATTR, "");
      valor.setAttribute("aria-label", tp.value);
      const quitar = elemento("button", tp.remove);
      quitar.type = "button";
      quitar.setAttribute(
        "aria-label",
        tp.removeLabel(
          r.value === "" ? tp.fields[nombre] : `${tp.performerKinds[r.kind]}: ${r.value}`,
        ),
      );
      const c = { tipo, valor };
      controles.push(c);
      quitar.addEventListener("click", () => {
        controles.splice(controles.indexOf(c), 1);
        div.remove();
      });
      div.append(tipo, " ", valor, " ", quitar);
      lista.append(div);
    };
    for (const r of filas) fila(r);
    const boton = elemento("button", anadir);
    boton.type = "button";
    boton.addEventListener("click", () => {
      fila({ kind: "group", value: "" });
      controles.at(-1)?.valor.focus();
    });
    fs.append(leyenda, lista, boton);
    return {
      el: fs,
      filas: () =>
        controles.map((c) => ({ kind: c.tipo.value as PerformerKind, value: c.valor.value })),
    };
  }

  /** El formulario del cambio, con la política de ahora. */
  function abrirFormulario(actual: Politica): void {
    elEstado.textContent = "";
    elError.replaceChildren();
    elCambiar.disabled = true;
    const d = draftOf(actual);
    const edicion = elemento("div");
    edicion.className = "politica-edicion";

    const textos: Record<Interruptor, string> = {
      review_enabled: tp.fields.review_enabled,
      reviewed_required: tp.reviewedRequired,
      in_force_on_approval: tp.fields.in_force_on_approval,
      approval_requires_rendered_pdf: tp.fields.approval_requires_rendered_pdf,
    };
    const casillas = {} as Record<Interruptor, HTMLInputElement>;
    const interruptores = elemento("fieldset");
    for (const k of Object.keys(textos) as Interruptor[]) {
      const [l, c] = casilla(`politica-${k}`, textos[k], d[k]);
      casillas[k] = c;
      interruptores.append(l, elemento("br"));
    }
    // Solo se muestra: no se cambia desde aquí (ni se manda nunca).
    const [lMfa, cMfa] = casilla(
      "politica-approval_requires_mfa",
      tp.fields.approval_requires_mfa,
      actual.approval_requires_mfa,
    );
    cMfa.disabled = true;
    const notaMfa = elemento("p", tp.mfaNote);
    notaMfa.className = "politica-nota-mfa";
    interruptores.append(lMfa, notaMfa);

    const registro = elemento("select");
    registro.id = "politica-approval_record";
    for (const [k, nombre] of Object.entries(t.inForce.records)) {
      const o = elemento("option", nombre);
      o.value = k;
      registro.append(o);
    }
    registro.value = d.approval_record;
    const lRegistro = elemento("label", tp.fields.approval_record);
    lRegistro.htmlFor = registro.id;

    const prefijos = elemento("input");
    prefijos.type = "text";
    prefijos.id = "politica-code_prefixes";
    prefijos.autocomplete = "off";
    prefijos.value = d.code_prefixes;
    prefijos.defaultValue = d.code_prefixes;
    prefijos.setAttribute(UNSENT_TEXT_ATTR, "");
    const lPrefijos = elemento("label", tp.fields.code_prefixes);
    lPrefijos.htmlFor = prefijos.id;
    const ayudaPrefijos = elemento("small", tp.prefixesHelp);

    const revisores = listaEjecutores("reviewers", d.reviewers, tp.addReviewer);
    const aprobadores = listaEjecutores("approvers", d.approvers, tp.addApprover);

    const motivo = elemento("textarea");
    motivo.id = "politica-motivo";
    motivo.setAttribute(UNSENT_TEXT_ATTR, "");
    motivo.rows = 3;
    motivo.required = true;
    const lMotivo = elemento("label", tp.reason(MAX_MOTIVO_BYTES));
    lMotivo.htmlFor = motivo.id;

    const problema = elemento("p");
    problema.className = "error-lista";
    problema.setAttribute("role", "alert");
    const revisar = elemento("button", tp.reviewChanges);
    revisar.type = "button";
    const cancelar = elemento("button", t.request.cancel);
    cancelar.type = "button";
    cancelar.addEventListener("click", cerrarFormulario);

    edicion.append(
      interruptores,
      lRegistro,
      " ",
      registro,
      elemento("br"),
      lPrefijos,
      " ",
      prefijos,
      " ",
      ayudaPrefijos,
      revisores.el,
      aprobadores.el,
      lMotivo,
      motivo,
      problema,
      revisar,
      " ",
      cancelar,
    );

    const borrador = (): PolicyDraft => ({
      review_enabled: casillas.review_enabled.checked,
      reviewed_required: casillas.reviewed_required.checked,
      in_force_on_approval: casillas.in_force_on_approval.checked,
      approval_requires_rendered_pdf: casillas.approval_requires_rendered_pdf.checked,
      approval_record: registro.value as RegistroAprobacion,
      code_prefixes: prefijos.value,
      reviewers: revisores.filas(),
      approvers: aprobadores.filas(),
    });

    revisar.addEventListener("click", () => {
      problema.replaceChildren();
      const pedido = policyRequest(op.kb, actual, borrador(), motivo.value);
      if (!pedido.ok) {
        problema.textContent = tp.problems[pedido.problem];
        return;
      }
      // La confirmación: cada cambio (antes → después) y el motivo. Volver deja el formulario como
      // estaba.
      const confirmacion = elemento("div");
      confirmacion.className = "politica-confirmacion";
      const lista = elemento("ul");
      lista.append(...pedido.changes.map((c) => elemento("li", changeText(c, t))));
      const elMotivo = elemento("p", `${t.request.reason}: ${pedido.params.reason ?? ""}`);
      const errorEnvio = elemento("p");
      errorEnvio.className = "error-lista";
      errorEnvio.setAttribute("role", "alert");
      const guardar = elemento("button", tp.save);
      guardar.type = "button";
      const volver = elemento("button", tp.back);
      volver.type = "button";
      volver.addEventListener("click", () => {
        confirmacion.remove();
        edicion.hidden = false;
        revisar.focus();
      });
      guardar.addEventListener("click", () => {
        const esta = ocultada;
        guardar.disabled = true;
        volver.disabled = true;
        errorEnvio.replaceChildren();
        elEstado.textContent = tp.saving;
        // Antes de mandar, la política otra vez: si otro la cambió desde que se leyó, lo de este
        // formulario (las listas van enteras) pisaría su cambio. Entonces no se manda nada, se pinta
        // la de ahora y se dice. Queda el rato entre esta
        // lectura y el cambio: el demonio no tiene un «si no cambió».
        void llamarRevision("kb/review.policy", { kb_id: op.kb }, pedir)
          .then((ahora) => {
            if (esta !== ocultada) return null;
            puedeCambiar = mayChangePolicy(ahora);
            // Ya no puede cambiarla (otro dueño, o la KB pasó al demonio): no se manda nada.
            if (!puedeCambiar) {
              politica = ahora.policy;
              pintar();
              cerrarFormulario();
              elEstado.textContent = "";
              return null;
            }
            if (policyChanges(actual, ahora.policy).length > 0) {
              politica = ahora.policy;
              pintar();
              cerrarFormulario();
              elEstado.textContent = tp.changedMeanwhile;
              return null;
            }
            return llamarRevision("kb/review.set_policy", pedido.params, pedir);
          })
          .then(
            (r) => {
              if (r === null || esta !== ocultada) return;
              politica = r.policy;
              pintar();
              cerrarFormulario();
              elEstado.textContent = r.event_id === null ? tp.savedNoEvent : tp.saved(r.event_id);
            },
            (e: unknown) => {
              if (esta !== ocultada) return;
              elEstado.textContent = "";
              mostrarError(errorEnvio, e, t, op.contacto?.());
              guardar.disabled = false;
              volver.disabled = false;
            },
          );
      });
      confirmacion.append(
        elemento("p", tp.confirmIntro),
        lista,
        elMotivo,
        errorEnvio,
        guardar,
        " ",
        volver,
      );
      edicion.hidden = true;
      form.append(confirmacion);
      guardar.focus();
    });

    form.replaceChildren(edicion);
    form.hidden = false;
    casillas.review_enabled.focus();
  }

  elCambiar.addEventListener("click", () => {
    if (politica !== null) abrirFormulario(politica);
  });
  elCsv.addEventListener("click", () => {
    if (politica === null) return;
    descargarCsv(
      declarationCsv(op.kb, politica, CSV_TEXT),
      nombreCsv("declaracion-permisos", op.kb),
    );
  });
  const trasImprimir = (): void => {
    document.body.classList.remove(CLASE_IMPRIMIR_POLITICA);
  };
  elImprimir.addEventListener("click", () => {
    if (politica === null) return;
    document.body.classList.add(CLASE_IMPRIMIR_POLITICA);
    addEventListener("afterprint", trasImprimir, { once: true });
    print();
  });
  // Sin política aún: ni la tabla ni sus botones, solo «Ver».
  pintar();
  // Solo cuando se pide (papel-kb.ts, policyShown).
  elVer.addEventListener("click", () => {
    void cargar();
  });
  return {
    show(si: boolean): void {
      seccion.hidden = !si;
      if (!si) {
        ocultada++;
        politica = null;
        puedeCambiar = false;
        pintar();
        cerrarFormulario();
        elEstado.textContent = "";
        elError.replaceChildren();
        elVer.disabled = false;
      }
    },
    // No pasa por show(false): un cambio ya confirmado se sigue mandando aunque se cambie de vista.
    desmontar(): void {
      removeEventListener("afterprint", trasImprimir);
      trasImprimir();
    },
  };
}
