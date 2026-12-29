// SPDX-License-Identifier: GPL-3.0-or-later
// La sección «Historial» de la columna derecha de una página (historial.ts): sus versiones, de la más
// nueva a la más vieja, con cuándo, qué y quién; «Ver más» pide las anteriores. Se pide la primera
// se abre la sección (no al cargar cada página), y cada vez que se vuelve a abrir: la página puede haber
// cambiado, es una sola petición, y restaurar se pide sobre la última versión leída. «Ver» y «Cambios»
// enseñan una versión en su fila. Lee por la sesión del SharedWorker (ClientePestana.leer:
// kb/history.list, get y diff). Todo con textContent.
import type { ClientePestana } from "./pestana.ts";
import { KIND_CLAVE_CERRADA } from "./mensajes.ts";
import { closeDialog, openDialog } from "./dialogos.ts";
import { uiLanguage, type Language } from "./idioma.ts";
import { HISTORY_TEXT } from "./textos-historial.ts";
import { CONTROLS_TEXT } from "./textos-controles.ts";
import { ErrorDeLectura } from "./pestana.ts";
import {
  leerDiferencias,
  leerListaHistorial,
  leerVersion,
  LecturaDeHistorial,
  releerTras,
  textoDeCuando,
  textoDeQuien,
  textoDeTipo,
  VERSIONES_POR_PAGINA,
  type Version,
} from "./historial.ts";

/** Lo que se dice si MAE no restaura (su kind), o la clave no está abierta. */
export function restoreRefusal(e: unknown, idioma: Language = uiLanguage()): string {
  const t = HISTORY_TEXT[idioma];
  const refusals: Readonly<Record<string, string>> = t.restoreRefusals;
  if (e instanceof ErrorDeLectura) {
    if (e.kind !== undefined && refusals[e.kind] !== undefined) return refusals[e.kind] ?? "";
    if (e.kind === KIND_CLAVE_CERRADA) return t.restoreRefusals.signature_required;
    return t.notRestored(e.message);
  }
  return t.notRestored(e instanceof Error ? e.message : String(e));
}

export function montarHistorial(
  raiz: ParentNode,
  cliente: Pick<ClientePestana, "leer" | "restoreVersion">,
  nodo: string,
  yo: () => string | undefined = () => undefined,
  /**
   * Avisa cuando la huella propia cambia (otra cuenta en la misma sesión del navegador): las filas ya
   * pintadas vuelven a decir quién, para que «tú» no quede en las de otro. Devuelve cómo dejar de oír.
   */
  alCambiarYo?: (f: () => void) => () => void,
): () => void {
  const seccion = raiz.querySelector<HTMLDetailsElement>("#seccion-historial");
  const lista = raiz.querySelector<HTMLElement>("#versiones");
  const estado = raiz.querySelector<HTMLElement>("#historial-estado");
  const mas = raiz.querySelector<HTMLButtonElement>("#versiones-mas");
  if (!seccion || !lista || !estado || !mas) return () => undefined;
  let vivo = true;
  let siguiente: number | null = null;
  // La lectura que vale y su última versión: lo que se restaura se pide sobre ella.
  const lectura = new LecturaDeHistorial();
  const doc = raiz instanceof Document ? raiz : (raiz as Node).ownerDocument;
  // El diálogo (wa-dialog en la carcasa; dialogos.ts).
  const dialog = doc?.querySelector<HTMLElement>("#dialogo-restaurar") ?? null;
  const dialogText = doc?.querySelector<HTMLElement>("#texto-restaurar") ?? null;
  const cancelRestore = doc?.querySelector<HTMLButtonElement>("#cancelar-restaurar") ?? null;
  let pending: { version: Version; button: HTMLButtonElement } | undefined;
  const t = HISTORY_TEXT[uiLanguage()];
  mas.textContent = t.more;

  /** El «quién» de cada fila pintada, con su versión, para volver a decirlo si cambia la huella propia. */
  const quienes = new Map<HTMLElement, Version>();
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
    quienes.set(quien, v);
    li.append(que, " ", cuando, " ", quien);
    const { latest } = lectura;
    const panel = document.createElement("div");
    panel.className = "version-vista";
    panel.hidden = true;
    // «Ver» y «Cambios» (las podadas ya no tienen contenido).
    if (!v.podada) for (const b of botonesDeVista(v, panel, latest)) li.append(" ", b);
    // Restaurar: las anteriores a la última (y no podadas), con su diálogo.
    if (latest !== null && v.seq < latest && !v.podada && dialog && dialogText) {
      const restore = document.createElement("button");
      restore.type = "button";
      restore.className = "boton-texto version-restaurar";
      restore.textContent = t.restoreThis;
      restore.setAttribute("aria-label", t.restoreLabel(v.seq));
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
    li.append(panel);
    return li;
  };

  const porQueNo = (e: unknown, otra: string): string => {
    const refusals: Readonly<Record<string, string>> = t.refusals;
    return e instanceof ErrorDeLectura && e.kind !== undefined && refusals[e.kind] !== undefined
      ? (refusals[e.kind] ?? "")
      : otra;
  };
  const parrafo = (dicho: string) => {
    const p = document.createElement("p");
    p.textContent = dicho;
    return p;
  };
  const bloque = (contenido: string) => {
    const pre = document.createElement("pre");
    pre.className = "version-texto";
    pre.tabIndex = 0;
    pre.textContent = contenido;
    return pre;
  };

  /** El texto de la versión `seq`, para su fila. */
  const verTexto = async (seq: number): Promise<HTMLElement[]> => {
    const c = leerVersion(await cliente.leer("kb/history.get", { node_id: nodo, seq }));
    const meta = [
      ...(c.estado === undefined ? [] : [`${t.state}: ${c.estado}`]),
      ...(c.prioridad === undefined ? [] : [`${t.priority}: ${c.prioridad}`]),
      ...(c.etiquetas.length === 0 ? [] : [`${t.tags}: ${c.etiquetas.join(", ")}`]),
      ...c.propiedades.map(([k, valor]) => `${k}: ${valor}`),
    ];
    const titulo = parrafo(c.titulo);
    titulo.className = "version-titulo";
    return [
      ...(c.verificada ? [] : [parrafo(t.notVerified)]),
      titulo,
      ...meta.map(parrafo),
      bloque(c.cuerpo),
    ];
  };
  /** Lo que cambió de la versión `from` a la `to`. */
  const verCambios = async (from: number, to: number): Promise<HTMLElement[]> => {
    const cambios = leerDiferencias(
      await cliente.leer("kb/history.diff", { node_id: nodo, from, to }),
    );
    return [
      parrafo(t.comparing(from, to)),
      ...(cambios.length === 0 ? [parrafo(t.noChanges)] : []),
      ...cambios.flatMap((c) => [parrafo(c.campo), bloque(c.texto)]),
    ];
  };

  /** Los botones de una fila que abren (o cierran) en `panel` su texto o sus cambios. */
  const botonesDeVista = (v: Version, panel: HTMLElement, latest: number | null) => {
    const botones: HTMLButtonElement[] = [];
    // Lo último que se pidió para este panel: una respuesta de antes no lo pisa.
    let pedido = 0;
    const boton = (dicho: string, etiqueta: string, leer: () => Promise<HTMLElement[]>) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "boton-texto";
      b.textContent = dicho;
      b.setAttribute("aria-label", etiqueta);
      b.setAttribute("aria-expanded", "false");
      b.addEventListener("click", () => {
        const abrir = b.getAttribute("aria-expanded") !== "true";
        for (const otro of botones) otro.setAttribute("aria-expanded", "false");
        const mio = ++pedido;
        panel.hidden = !abrir;
        panel.replaceChildren();
        if (!abrir) return;
        b.setAttribute("aria-expanded", "true");
        panel.append(parrafo(t.readingVersion));
        leer().then(
          (partes) => {
            if (vivo && mio === pedido) panel.replaceChildren(...partes);
          },
          (e: unknown) => {
            if (vivo && mio === pedido)
              panel.replaceChildren(parrafo(porQueNo(e, t.versionFailed)));
          },
        );
      });
      botones.push(b);
    };
    boton(t.view, t.viewLabel(v.seq), () => verTexto(v.seq));
    if (latest !== null && v.seq < latest)
      boton(t.changes, t.changesLabel(v.seq), () => verCambios(v.seq, latest));
    return botones;
  };

  // Una respuesta de una lectura anterior (un «Ver más» en curso al restaurar) no se añade a la
  // lista nueva (LecturaDeHistorial).
  const pedir = async (antes: number | null, done?: string) => {
    const mine = lectura.generacion;
    estado.textContent = t.reading;
    mas.disabled = true;
    try {
      const r = await cliente.leer("kb/history.list", {
        node_id: nodo,
        limit: VERSIONES_POR_PAGINA,
        ...(antes === null ? {} : { before_seq: antes }),
      });
      if (!vivo || mine !== lectura.generacion) return;
      const p = leerListaHistorial(r);
      if (!lectura.llega(mine, antes, p)) return;
      lista.append(...p.versiones.map(fila));
      siguiente = p.siguiente;
      estado.textContent = done ?? (lista.childElementCount === 0 ? t.empty : t.complete);
    } catch (e) {
      if (!vivo || mine !== lectura.generacion) return;
      estado.textContent = porQueNo(e, t.readFailed);
    } finally {
      if (vivo && mine === lectura.generacion) {
        mas.hidden = siguiente === null;
        mas.disabled = false;
      }
    }
  };

  /** Lee el historial desde el principio; `done`, lo que dice al acabar (si no, lo de siempre). */
  const desde0 = (done?: string) => {
    lectura.desdeElPrincipio();
    lista.replaceChildren();
    quienes.clear();
    siguiente = null;
    return pedir(null, done);
  };
  const alAbrir = () => {
    if (seccion.open) void desde0();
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
    const { latest } = lectura;
    if (!p || latest === null) return;
    const seq = p.version.seq;
    p.button.disabled = true;
    estado.textContent = t.restoring(seq);
    cliente.restoreVersion(nodo, seq, latest).then(
      () => {
        if (!vivo) return;
        // La versión nueva (la restaurada) sale arriba al leer otra vez.
        void desde0(t.restored(seq));
      },
      (e: unknown) => {
        if (!vivo) return;
        if (releerTras(e instanceof ErrorDeLectura ? e.kind : undefined)) {
          // La última versión vista ya no lo es: se lee otra vez, y la negativa se sigue diciendo.
          void desde0(restoreRefusal(e)).then(() => {
            if (!vivo) return;
            const otra = lista.querySelector<HTMLElement>(
              `li[data-seq="${String(seq)}"] .version-restaurar`,
            );
            (otra ?? seccion.querySelector("summary"))?.focus();
          });
          return;
        }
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
  const dejarDeOir = alCambiarYo?.(() => {
    for (const [el, v] of quienes) el.textContent = textoDeQuien(v, yo());
  });
  return () => {
    vivo = false;
    dejarDeOir?.();
    seccion.removeEventListener("toggle", alAbrir);
    mas.removeEventListener("click", alMas);
    cancelRestore?.removeEventListener("click", alCancelar);
    form?.removeEventListener("submit", alConfirmar);
  };
}
