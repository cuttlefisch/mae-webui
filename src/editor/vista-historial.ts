// SPDX-License-Identifier: GPL-3.0-or-later
// La sección «Historial» de la columna derecha de una página (historial.ts): sus versiones, de la más
// nueva a la más vieja, con cuándo, qué y quién; «Ver más» pide las anteriores. Se pide la primera
// vez que se abre la sección (no al cargar cada página). Lee por la sesión del SharedWorker
// (ClientePestana.leer: kb/history.list). Todo con textContent.
import type { ClientePestana } from "./pestana.ts";
import { closeDialog, openDialog } from "./dialogos.ts";
import { uiLanguage } from "./idioma.ts";
import { CONTROLS_TEXT } from "./textos-controles.ts";
import { ErrorDeLectura } from "./pestana.ts";
import {
  leerListaHistorial,
  textoDeCuando,
  textoDeQuien,
  textoDeTipo,
  VERSIONES_POR_PAGINA,
  type Version,
} from "./historial.ts";

/** Lo que se dice cuando no se puede leer, por el kind de MAE. */
const NEGATIVAS: Readonly<Record<string, string>> = {
  not_member: "No puedes leer el historial de esta página.",
  e2e_unsupported: "Esta KB está cifrada de extremo a extremo: su historial no se guarda en MAE.",
  // Quien solo lee la versión publicada (MAE, ADR-113 enmienda 5): el historial es de quien edita.
  published_view_only: "Solo ves la versión publicada: el historial es para quien edita la página.",
};

/** Lo que se dice si MAE no restaura (su kind), o la clave no está abierta. */
const RESTORE_REFUSALS: Readonly<Record<string, string>> = {
  stale_version:
    "La página cambió mientras tanto: no se restauró. Mira el historial otra vez y vuelve a elegir.",
  signature_required: "Abre tu clave: restaurar una versión va firmado.",
  signature_invalid: "MAE no aceptó la firma. Abre tu clave otra vez y vuelve a probar.",
  epoch_fenced: "Tu permiso en esta KB acaba de cambiar. Vuelve a probar en un momento.",
  invalid_transition: "La petición llegó tarde (más de unos minutos). Vuelve a probar.",
  role_forbidden: "Solo quien edita esta página puede restaurar una versión.",
  published_view_only: "Solo ves la versión publicada: restaurar es para quien edita la página.",
};

export function restoreRefusal(e: unknown): string {
  if (e instanceof ErrorDeLectura) {
    if (e.kind !== undefined && RESTORE_REFUSALS[e.kind] !== undefined)
      return RESTORE_REFUSALS[e.kind] ?? "";
    if (/abre tu clave/i.test(e.message)) return "Abre tu clave: restaurar una versión va firmado.";
    return `No se restauró: ${e.message}`;
  }
  return `No se restauró: ${e instanceof Error ? e.message : String(e)}`;
}

export function montarHistorial(
  raiz: ParentNode,
  cliente: Pick<ClientePestana, "leer" | "restoreVersion">,
  nodo: string,
  yo: () => string | undefined = () => undefined,
): () => void {
  const seccion = raiz.querySelector<HTMLDetailsElement>("#seccion-historial");
  const lista = raiz.querySelector<HTMLElement>("#versiones");
  const estado = raiz.querySelector<HTMLElement>("#historial-estado");
  const mas = raiz.querySelector<HTMLButtonElement>("#versiones-mas");
  if (!seccion || !lista || !estado || !mas) return () => undefined;
  let vivo = true;
  let pedida = false;
  let siguiente: number | null = null;
  // La última versión vista (la primera de la primera página): lo que se restaura se pide sobre ella.
  let latest: number | null = null;
  const doc = raiz instanceof Document ? raiz : (raiz as Node).ownerDocument;
  // El diálogo (wa-dialog en la carcasa; dialogos.ts).
  const dialog = doc?.querySelector<HTMLElement>("#dialogo-restaurar") ?? null;
  const dialogText = doc?.querySelector<HTMLElement>("#texto-restaurar") ?? null;
  const cancelRestore = doc?.querySelector<HTMLButtonElement>("#cancelar-restaurar") ?? null;
  let pending: { version: Version; button: HTMLButtonElement } | undefined;

  const fila = (v: Version) => {
    const li = document.createElement("li");
    li.dataset["seq"] = String(v.seq);
    const que = document.createElement("span");
    que.className = "version-que";
    que.textContent = `v${String(v.seq)} · ${textoDeTipo(v)}`;
    const cuando = document.createElement("time");
    cuando.dateTime = v.creada;
    cuando.textContent = textoDeCuando(v.creada);
    const quien = document.createElement("span");
    quien.className = "version-quien";
    quien.textContent = textoDeQuien(v, yo());
    li.append(que, " ", cuando, " ", quien);
    // Restaurar: las anteriores a la última (y no podadas), con su diálogo.
    if (latest !== null && v.seq < latest && !v.podada && dialog && dialogText) {
      const restore = document.createElement("button");
      restore.type = "button";
      restore.className = "boton-texto version-restaurar";
      restore.textContent = "Restaurar esta versión";
      restore.setAttribute("aria-label", `Restaurar la versión ${String(v.seq)}`);
      restore.addEventListener("click", () => {
        pending = { version: v, button: restore };
        dialogText.textContent = CONTROLS_TEXT[uiLanguage()].restore.text(
          v.seq,
          textoDeCuando(v.creada),
        );
        openDialog(dialog, cancelRestore ?? dialog);
      });
      li.append(" ", restore);
    }
    if (v.resumen !== undefined) {
      const r = document.createElement("p");
      r.className = "version-resumen";
      r.textContent = v.resumen;
      li.append(r);
    }
    return li;
  };

  // Cada lectura desde el principio deja atrás las de antes: una respuesta que llega después (un
  // «Ver más» en curso al restaurar) no se añade a la lista nueva.
  let generation = 0;
  const pedir = async (antes: number | null, done?: string) => {
    const mine = generation;
    estado.textContent = "Leyendo el historial…";
    mas.disabled = true;
    try {
      const r = await cliente.leer("kb/history.list", {
        node_id: nodo,
        limit: VERSIONES_POR_PAGINA,
        ...(antes === null ? {} : { before_seq: antes }),
      });
      if (!vivo || mine !== generation) return;
      const p = leerListaHistorial(r);
      if (antes === null) latest = p.versiones[0]?.seq ?? null;
      lista.append(...p.versiones.map(fila));
      siguiente = p.siguiente;
      estado.textContent =
        done ??
        (lista.childElementCount === 0
          ? "Aún no hay versiones de esta página."
          : "Todo el historial desde que se empezó a registrar.");
    } catch (e) {
      if (!vivo || mine !== generation) return;
      estado.textContent =
        e instanceof ErrorDeLectura && e.kind !== undefined && NEGATIVAS[e.kind] !== undefined
          ? (NEGATIVAS[e.kind] ?? "")
          : "No se pudo leer el historial. Vuelve a abrir la sección para probar otra vez.";
      pedida = false;
    } finally {
      if (vivo && mine === generation) {
        mas.hidden = siguiente === null;
        mas.disabled = false;
      }
    }
  };

  /** Lee el historial desde el principio; `done`, lo que dice al acabar (si no, lo de siempre). */
  const desde0 = (done?: string) => {
    generation++;
    lista.replaceChildren();
    siguiente = null;
    latest = null;
    void pedir(null, done);
  };
  const alAbrir = () => {
    if (!seccion.open || pedida) return;
    pedida = true;
    desde0();
  };
  const alCancelar = () => {
    const back = pending?.button;
    pending = undefined;
    if (dialog)
      void closeDialog(dialog).then(() => {
        back?.focus();
      });
  };
  const alConfirmar = (ev: Event) => {
    ev.preventDefault();
    if (dialog) void closeDialog(dialog);
    const p = pending;
    pending = undefined;
    if (!p || latest === null) return;
    const seq = p.version.seq;
    p.button.disabled = true;
    estado.textContent = `Restaurando la versión ${String(seq)}…`;
    cliente.restoreVersion(nodo, seq, latest).then(
      () => {
        if (!vivo) return;
        // La versión nueva (la restaurada) sale arriba al leer otra vez.
        desde0(`Restaurada la versión ${String(seq)}. Arriba, la versión nueva.`);
      },
      (e: unknown) => {
        if (!vivo) return;
        p.button.disabled = false;
        estado.textContent = restoreRefusal(e);
        p.button.focus();
      },
    );
  };
  const form = dialog?.querySelector("form") ?? null;
  cancelRestore?.addEventListener("click", alCancelar);
  form?.addEventListener("submit", alConfirmar);
  const alMas = () => {
    if (siguiente !== null) void pedir(siguiente);
  };
  seccion.addEventListener("toggle", alAbrir);
  mas.addEventListener("click", alMas);
  return () => {
    vivo = false;
    seccion.removeEventListener("toggle", alAbrir);
    mas.removeEventListener("click", alMas);
    cancelRestore?.removeEventListener("click", alCancelar);
    form?.removeEventListener("submit", alConfirmar);
  };
}
