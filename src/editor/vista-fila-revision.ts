// SPDX-License-Identifier: GPL-3.0-or-later
// La fila del estado de la revisión de la página (fila-revision.ts), en «Estado y prioridad»: se pide
// al montar la página, al volver a ella (el foco de la ventana) y al quedar guardado lo escrito; si la KB no tiene revisión de
// documentos (o no se puede leer), no se ve. Si la página es un borrador sin revisión abierta, con
// «Pedir la revisión»: su diálogo (app.html, #dialogo-pedir-revision) pide el motivo y, si se quiere,
// el nombre del conjunto, y manda kb/review.request por el servidor con la versión de ahora:
// kb/review.status se vuelve a leer al abrir el diálogo, justo antes de mandar y tras stale_version.
// Todo con textContent; los textos, del catálogo (textos-revision.ts).
import { pedidoDeConjunto, textoDeError } from "./almacen.ts";
import { closeButton, closeDialog, openDialog } from "./dialogos.ts";
import { canRequestReview, filaRevision, requestRefusal } from "./fila-revision.ts";
import { uiLanguage, type Language } from "./idioma.ts";
import { ErrorRevision, llamarRevision, type Pedir } from "./revisiones.ts";
import { CONTROLS_TEXT } from "./textos-controles.ts";
import { appendStepUpLink } from "./step-up.ts";
import { REVISION_TEXT } from "./textos-revision.ts";

export interface FilaRevisionDeps {
  kb: string;
  nodo: string;
  revisiones: string;
  pedir?: Pedir;
  /** El título de la página ahora (lo que se escribe en el campo, o su id). */
  pageTitle?: () => string;
  language?: Language;
  /** Avisa cada vez que lo escrito queda todo guardado; devuelve cómo dejar de oír. */
  alGuardado?: (f: () => void) => () => void;
}

/**
 * La espera tras «todo guardado» antes de volver a leer la fila: mientras se escribe, cada pausa
 * guarda, y solo la última de una ráfaga pide kb/review.status. La versión que se manda no depende de
 * esta espera (se lee al mandar).
 */
export const ESPERA_REPINTADO_MS = 1000;

export function montarFilaRevision(raiz: ParentNode, o: FilaRevisionDeps): () => void {
  const fila = raiz.querySelector<HTMLElement>("#fila-revision");
  if (!fila) return () => undefined;
  const doc = fila.ownerDocument;
  const lang = o.language ?? uiLanguage();
  const t = REVISION_TEXT[lang];
  const pedir = o.pedir ?? ((u, i) => fetch(u, i));
  const byId = (id: string): HTMLElement | null => doc.getElementById(id);
  let vivo = true;
  /** La versión de la página en la última lectura de kb/review.status (la que se pide revisar). */
  let version = "";
  /** Lo último dicho (p. ej. «Review requested.»), al final de la fila hasta que se repinta. */
  let dicho = "";

  // El diálogo (fuera de las columnas, en el documento, como el de borrar una página): todas sus
  // partes, o ninguna (sin él, la fila sin «Pedir la revisión»).
  const dialogo = byId("dialogo-pedir-revision");
  const form = dialogo?.querySelector("form") ?? null;
  const motivo = byId("motivo-pedir-revision");
  const nombre = byId("nombre-pedir-revision");
  const error = byId("error-pedir-revision");
  const enviar = byId("enviar-pedir-revision");
  const cancelar = byId("cancelar-pedir-revision");
  const dlg =
    dialogo &&
    form &&
    motivo instanceof HTMLTextAreaElement &&
    nombre instanceof HTMLInputElement &&
    error &&
    enviar instanceof HTMLButtonElement &&
    cancelar instanceof HTMLButtonElement
      ? { dialogo, form, motivo, nombre, error, enviar, cancelar }
      : null;
  // El mismo botón en todos los repintados: el diálogo, al cerrarse, le devuelve el foco.
  let boton: HTMLButtonElement | null = null;
  /** La última lectura para pintar: una respuesta anterior que llegue después no pinta. */
  let lectura = 0;
  /** Cada apertura del diálogo: un envío que aún lee la versión no sigue en otra. */
  let apertura = 0;

  const leerEstado = () =>
    llamarRevision("kb/review.status", { kb_id: o.kb, node_id: o.nodo }, pedir);

  const texto = (id: string, s: string) => {
    const el = byId(id);
    if (el) el.textContent = s;
  };
  const decirError = (s: string, codigo = "") => {
    if (!dlg) return;
    if (codigo === "") dlg.error.textContent = s;
    else {
      const c = doc.createElement("code");
      c.textContent = codigo;
      dlg.error.replaceChildren(`${s} `, c);
    }
    dlg.error.hidden = s === "";
  };

  const pintar = async () => {
    const esta = ++lectura;
    try {
      const e = await leerEstado();
      if (!vivo || esta !== lectura) return;
      version = e.working_version;
      const f = filaRevision(e, t);
      const enlace = doc.createElement("a");
      enlace.href = o.revisiones;
      enlace.textContent = t.row.seeAll;
      const partes: (string | Node)[] = [f.linea];
      if (f.espera !== null) partes.push(doc.createElement("br"), f.espera);
      if (f.revisar !== null) {
        const s = doc.createElement("span");
        s.className = "fila-revisar";
        s.textContent = f.revisar;
        partes.push(doc.createElement("br"), s);
      }
      partes.push(doc.createElement("br"), enlace);
      if (dlg && canRequestReview(e)) {
        if (boton === null) {
          boton = doc.createElement("button");
          boton.type = "button";
          boton.id = "pedir-revision";
          boton.className = "boton-pequeno pedir-revision-boton";
          boton.textContent = t.request.button;
          boton.addEventListener("click", abrir);
        }
        partes.push(boton);
      }
      if (dicho !== "") {
        const s = doc.createElement("span");
        s.setAttribute("role", "status");
        s.className = "oculto-visual";
        s.textContent = dicho;
        partes.push(s);
      }
      fila.replaceChildren(...partes);
      fila.hidden = false;
    } catch {
      if (vivo && esta === lectura) fila.hidden = true;
    }
  };

  function abrir(): void {
    if (!dlg) return;
    const { dialogo, motivo, nombre, enviar } = dlg;
    dialogo.setAttribute("label", t.request.title);
    if (!dialogo.querySelector(".dialogo-cerrar"))
      dialogo.prepend(closeButton(CONTROLS_TEXT[lang].dialog.close, doc));
    texto("intro-pedir-revision", t.request.intro);
    texto("etiqueta-docs-pedir-revision", t.request.documentsLabel);
    texto("etiqueta-motivo-pedir-revision", t.request.reason);
    texto("ayuda-motivo-pedir-revision", t.request.reasonHelp);
    texto("etiqueta-nombre-pedir-revision", t.request.setName);
    texto("ayuda-nombre-pedir-revision", t.request.setNameHelp);
    texto("enviar-pedir-revision", t.request.send);
    texto("cancelar-pedir-revision", t.request.cancel);
    const docs = byId("docs-pedir-revision");
    if (docs) {
      const li = doc.createElement("li");
      // Aislado (bdi): un título de derecha a izquierda no descoloca lo de al lado.
      const b = doc.createElement("bdi");
      b.textContent = o.pageTitle?.() ?? o.nodo;
      li.append(b);
      docs.replaceChildren(li);
    }
    motivo.value = "";
    nombre.value = "";
    decirError("");
    enviar.disabled = false;
    openDialog(dialogo, motivo);
    apertura++;
    void pintar();
  }

  const alCancelar = () => {
    if (!dlg) return;
    void closeDialog(dlg.dialogo).then(() => {
      boton?.focus();
    });
  };

  const alEnviar = (ev: Event) => {
    ev.preventDefault();
    if (!dlg) return;
    const { dialogo, motivo, nombre, enviar } = dlg;
    const pedido = () =>
      pedidoDeConjunto(o.kb, [{ node_id: o.nodo, version }], nombre.value, motivo.value);
    const p = pedido();
    if (!p.ok) {
      decirError(t.request.problems[p.problema]);
      motivo.focus();
      return;
    }
    enviar.disabled = true;
    enviar.textContent = t.request.sending;
    decirError("");
    const esta = apertura;
    /** Se cerró (o se volvió a abrir) mientras se leía la versión: ese envío ya no se manda. */
    const dejado = () =>
      !vivo || esta !== apertura || !(dialogo as HTMLElement & { open?: boolean }).open;
    const mandar = async (): Promise<boolean> => {
      // La versión de ahora, no la de cuando se pintó la fila: la página pudo cambiar después.
      const e = await leerEstado();
      if (dejado()) return false;
      version = e.working_version;
      const q = pedido();
      if (!q.ok) throw new Error(q.problema);
      await llamarRevision("kb/review.request", q.params, pedir);
      return true;
    };
    mandar().then(
      async (mandado) => {
        if (!mandado) return;
        enviar.textContent = t.request.send;
        await closeDialog(dialogo);
        if (!vivo) return;
        dicho = t.request.sent;
        await pintar();
        // El foco, donde estaba el botón (que ya no está: la página está en revisión).
        fila.querySelector("a")?.focus();
      },
      (e: unknown) => {
        if (!vivo || esta !== apertura) return;
        enviar.disabled = false;
        enviar.textContent = t.request.send;
        const kind = e instanceof ErrorRevision ? e.kind : "";
        // La negativa propia de pedir la revisión; lo demás, con el texto del catálogo general.
        const r = Object.hasOwn(t.request.refusals, kind)
          ? requestRefusal(kind, t)
          : textoDeError(e, t);
        decirError(r.texto, r.codigo);
        appendStepUpLink(dlg.error, kind, t.page.confirmIdentity);
        motivo.focus();
        // La página cambió: la fila, otra vez con lo de ahora; el diálogo sigue, con lo escrito.
        if (kind === "stale_version") void pintar();
      },
    );
  };

  dlg?.cancelar.addEventListener("click", alCancelar);
  dlg?.form.addEventListener("submit", alEnviar);
  void pintar();
  const alVolver = () => {
    void pintar();
  };
  addEventListener("focus", alVolver);
  let espera: ReturnType<typeof setTimeout> | undefined;
  const dejarDeOir = o.alGuardado?.(() => {
    clearTimeout(espera);
    espera = setTimeout(alVolver, ESPERA_REPINTADO_MS);
  });
  return () => {
    vivo = false;
    clearTimeout(espera);
    dejarDeOir?.();
    removeEventListener("focus", alVolver);
    dlg?.cancelar.removeEventListener("click", alCancelar);
    dlg?.form.removeEventListener("submit", alEnviar);
  };
}
