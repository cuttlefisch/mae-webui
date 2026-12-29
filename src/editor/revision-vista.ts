// SPDX-License-Identifier: GPL-3.0-or-later
// La página de la revisión de una KB (revision.html): las solicitudes pendientes (kb/review.pending,
// página a página con «Más») y, en cada una, los actos que ofrece almacen.ts. Rechazar y retirar
// piden un motivo; revisado admite un comentario; todo acto se confirma antes de mandarse. Tras un
// acto, la lista se vuelve a pedir desde el principio.
//
// Los PDF de cada revisión: en revisión, se adjunta su PDF (kb/review.status da su fuente congelada,
// se sube y se une con kb/review.attach_rendered_pdf); aprobar lee antes la revisión (kb/query.get) y
// aprueba la huella de su PDF vigente, que la confirmación muestra; aprobada, se sube el firmado
// (kb/review.attach_signed_pdf); y uno puesto por error se anula, con su motivo. Antes de adjuntar el
// de la revisión, su texto congelado pasa la revisión previa (pre-export.ts): lo que impide, impide.
//
// Lo que se ofrece es una pista: el demonio decide, y su negativa se muestra siempre (su texto y su
// kind). Todo con textContent: nada de lo que contesta el demonio se lee como marcado.
import { rpcRequest } from "./rpc.ts";
import {
  ACCIONES,
  actoDe,
  codigoDe,
  conReconocimiento,
  esperaEntradaEnVigor,
  todoAprobado,
  derogacionDe,
  esBloqueoSuave,
  seOfreceExcepcion,
  reconocibleSegunMae,
  anulacionDe,
  errorDePdf,
  fuenteDeRevision,
  huellaParaAprobar,
  textoAprobacion,
  textoDeError,
  unirPendientes,
  vistaSolicitud,
  type Accion,
  type AccionAdjunto,
  type ActoPedido,
  type BloqueoSuave,
  type TipoAdjuntoEditor,
  type VistaSolicitud,
} from "./almacen.ts";
import { uiLanguage, type Language } from "./idioma.ts";
import {
  blocksPdf,
  readHighlightLanguages,
  runPreExport,
  type PreExportFinding,
} from "./pre-export.ts";
import { appendStepUpLink } from "./step-up.ts";
import { REVISION_TEXT, type RevisionText } from "./textos-revision.ts";

/**
 * Los CSV (la lista maestra y la historia de una solicitud) van siempre en español, sea cual sea el
 * idioma de la interfaz: son registros de la revisión de documentos, en español, y
 * quien los procese no debe ver cambiar las cabeceras ni los valores según quién los descargó.
 */
export const CSV_TEXT: RevisionText = REVISION_TEXT.es;
import {
  ErrorRevision,
  llamarConsultaRevision,
  llamarConsultaRevisionEntera,
  postRpc,
  RUTA_CONSULTA_REVISION,
  llamarRevision,
  llamarTituloRevision,
  subirPdf,
  type Condicion,
  type Pedir,
  type Politica,
  type Solicitud,
  negativaDelDemonio,
} from "./revisiones.ts";
import {
  celdasHistoria,
  celdasListaMaestra,
  columnasListaMaestra,
  csvHistoria,
  csvListaMaestra,
  filasListaMaestra,
  historiaDeSolicitud,
  registroDeLaKb,
  MAX_PAGINAS,
  nombreCsv,
  unirEnVigor,
  type FilaHistoria,
  type HistoriaSolicitud,
} from "./almacen.ts";
import type { EventoExportado, FilaEnVigor, ResultadosRevision } from "./revisiones.ts";
import { UNSENT_TEXT_ATTR } from "./texto-sin-mandar.ts";

export interface OpcionesRevision {
  kb: string;
  /** Por dónde van las peticiones (por omisión, fetch al mismo origen). */
  pedir?: Pedir;
  /** La política de la KB, si se conoce: sin ella, «Revisado» no se ofrece. */
  politica?: Politica | null;
  /**
   * Si la página lee la política ella misma (kb/review.policy) con su primera carga, cuando no se le
   * da `politica`. La app lo pide; sin ello, la página hace solo lo que se le da.
   */
  leerPolitica?: boolean;
  /**
   * La dirección de una revisión (parametros.ts, enlaceDeRevision). Con ella, cada fila pendiente
   * muestra el título congelado de su revisión (kb/query.get) y el enlace a leerla.
   */
  hrefRevision?: (node_id: string, revision_id: string) => string;
  /** El idioma de los textos (por omisión, el de la interfaz). */
  language?: Language;
  /**
   * El buzón de MAE_WEB_CONTACTO_ACCESO (de la sesión: /_/yo), el último que se sabe: va en la negativa
   * a una clave sin confirmar como de una persona (agent_forbidden).
   */
  contacto?: () => string | undefined;
  /**
   * Una lectura del demonio por la sesión del editor (su KB): de ahí salen los títulos de la KB para
   * la revisión previa al PDF (kb/query.titles). Sin ella, los enlaces no se comprueban: avisan.
   */
  leer?: (metodo: string, params: Record<string, unknown>) => Promise<unknown>;
}

/** Los textos de la página: los del idioma pedido, o los del idioma de la interfaz. */
export const textosDe = (op: { language?: Language }): RevisionText =>
  REVISION_TEXT[op.language ?? uiLanguage()];

/** Pone `texto` en el elemento `sel` de `raiz` (lo estático de la plantilla); sin él, nada. */
function ponerTexto(raiz: ParentNode, sel: string, texto: string): void {
  const e = raiz.querySelector<HTMLElement>(sel);
  if (e !== null) e.textContent = texto;
}

/**
 * Lo que encontró la revisión previa al PDF: qué impide y qué avisa, cada cosa con su línea (o «Título»)
 * y su motivo. Todo con textContent: el texto de la revisión no se lee como marcado.
 */
export function pintarPrevia(
  el: HTMLElement,
  hallazgos: readonly PreExportFinding[],
  t: RevisionText,
): void {
  const P = t.page.preExport;
  if (hallazgos.length === 0) {
    el.replaceChildren(elemento("p", P.clean));
    return;
  }
  const lista = elemento("ul");
  for (const h of hallazgos) {
    const li = elemento("li");
    li.className = h.level === "fail" ? "previa-impide" : "previa-aviso";
    const donde = h.line === 0 ? P.title : P.line(h.line);
    const motivo =
      P.reason(h.reason) + (h.unchecked === undefined ? "" : ` ${P.unchecked[h.unchecked]}`);
    li.append(
      elemento("strong", `${h.level === "fail" ? P.fail : P.warn}: `),
      `${donde}. ${motivo}`,
    );
    if (h.text !== "") li.append(" ", elemento("code", h.text));
    lista.append(li);
  }
  el.replaceChildren(elemento("p", blocksPdf(hallazgos) ? P.blocked : P.warnings), lista);
}

/** Manda un acto por el servidor. */
async function mandar(a: ActoPedido, pedir: Pedir): Promise<void> {
  switch (a.metodo) {
    case "kb/review.act":
      await llamarRevision(a.metodo, a.params, pedir);
      return;
    case "kb/review.approve":
      await llamarRevision(a.metodo, a.params, pedir);
      return;
    case "kb/review.reject":
      await llamarRevision(a.metodo, a.params, pedir);
      return;
    case "kb/review.withdraw":
      await llamarRevision(a.metodo, a.params, pedir);
      return;
    case "kb/review.derogate":
      await llamarRevision(a.metodo, a.params, pedir);
      return;
    case "kb/review.enter_into_force":
      await llamarRevision(a.metodo, a.params, pedir);
      return;
  }
}

/** Un error en `el`: su texto y, en <code>, su kind (o dónde falló). */
export function mostrarError(
  el: HTMLElement,
  e: unknown,
  t: RevisionText,
  contacto?: string,
): void {
  const err = textoDeError(e, t, contacto);
  const c = document.createElement("code");
  c.textContent = err.codigo;
  el.replaceChildren(`${err.texto} `, c);
  if (e instanceof ErrorRevision) appendStepUpLink(el, e.kind, t.page.confirmIdentity);
}

function hora(marca: string, t: RevisionText): HTMLTimeElement {
  const el = document.createElement("time");
  el.dateTime = marca;
  const d = new Date(marca);
  el.textContent = Number.isNaN(d.getTime()) ? marca : d.toLocaleString(t.locale);
  return el;
}

export function elemento<K extends keyof HTMLElementTagNameMap>(
  etiqueta: K,
  texto?: string,
): HTMLElementTagNameMap[K] {
  const e = document.createElement(etiqueta);
  if (texto !== undefined) e.textContent = texto;
  return e;
}

/**
 * La KB prohíbe que el autor actúe, sin excepción (forbid_self_approval): se dice en `error`, con el
 * kind, y en `formulario` no se ofrece hacerlo igual. Solo queda cancelar.
 */
function sinExcepcion(
  t: RevisionText,
  error: HTMLElement,
  formulario: HTMLElement,
  kind: string,
  cancelar: HTMLButtonElement,
): void {
  const c = elemento("code", kind);
  error.replaceChildren(`${t.page.selfApprovalForbidden} `, c);
  // Solo queda cancelar: ni el motivo, ni «hacerlo igual», ni volver a confirmar (un texto
  // tecleado los volvería a activar, y MAE lo negaría otra vez).
  formulario.replaceChildren(cancelar);
  cancelar.disabled = false;
}

/** Monta la página en `raiz` (el <main> de revision.html) y pide la primera página. */
export function montarRevision(
  raiz: HTMLElement,
  op: OpcionesRevision,
): { cargada: Promise<void>; desmontar(): void } {
  const pedir: Pedir = op.pedir ?? ((u, i) => fetch(u, i));
  // La política de la KB (kb/review.policy: la lee cualquier miembro y no es un acto, nadie la
  // registra). Con ella, la página ofrece «Revisado» si la KB lo pide (required_acts) y sabe si la KB
  // prohíbe la autoaprobación sin excepción (forbid_self_approval). Con leerPolitica (la app), se lee con
  // la primera carga; si no se pudo, null (sin «Revisado», y el bloqueo suave como antes), y se vuelve a
  // intentar en la siguiente. Sin leerPolitica, solo la que se le da.
  let politica: Politica | null = op.politica ?? null;
  let politicaLeida: Promise<Politica | null> | null =
    politica !== null || op.leerPolitica !== true ? Promise.resolve(politica) : null;
  // Si quien mira es el propietario (lo dice la misma lectura): solo a él se le ofrece poner un código.
  let propietario = false;
  const leerPolitica = (): Promise<Politica | null> =>
    (politicaLeida ??= llamarRevision("kb/review.policy", { kb_id: op.kb }, pedir).then(
      (r) => {
        propietario = r.you.owner;
        return r.policy;
      },
      () => {
        politicaLeida = null;
        return null;
      },
    ));
  /**
   * Tras una negativa, la política de ahora: el interruptor pudo cambiar con la página abierta. Solo
   * si la página la lee (leerPolitica); la que se le da no cambia.
   */
  const releerPolitica = (): Promise<Politica | null> => {
    if (op.leerPolitica === true) politicaLeida = null;
    return leerPolitica();
  };
  const t = textosDe(op);
  /** Los títulos congelados ya leídos, por revisión (no cambian). */
  const titulos = new Map<string, string>();
  // Lo que se lee después de pintar (títulos, estados), de una en una: el servidor limita las
  // peticiones de cada persona.
  let cola: Promise<void> = Promise.resolve();
  const encolar = (tarea: () => Promise<void>): void => {
    cola = cola.then(tarea).catch(() => undefined);
  };
  const buscar = (sel: string): HTMLElement => {
    const e = raiz.querySelector<HTMLElement>(sel);
    if (e === null) throw new Error(`revision.html no tiene ${sel}`);
    return e;
  };
  const elEstado = buscar("#revision-estado");
  const elError = buscar("#revision-error");
  const elLista = buscar("#pendientes");
  const elAviso = buscar("#pendientes-aviso");
  const elMas = buscar("#pendientes-mas") as HTMLButtonElement;
  ponerTexto(raiz, "h1", t.page.title);
  ponerTexto(raiz, "#h-pendientes", t.page.pending);
  elMas.textContent = t.page.more;

  let lista: Solicitud[] = [];
  let cursor: string | null = null;
  // Cada carga lleva su número: la respuesta de una carga que otra ya sustituyó no se pinta.
  let carga = 0;
  /** La vista ya no está: no se lee ni se pinta nada más. */
  let desmontada = false;

  async function cargar(desdeCero: boolean): Promise<void> {
    if (desmontada) return;
    const esta = ++carga;
    elMas.disabled = true;
    elError.replaceChildren();
    try {
      const [r, p] = await Promise.all([
        llamarRevision(
          "kb/review.pending",
          { kb_id: op.kb, ...(desdeCero || cursor === null ? {} : { cursor }) },
          pedir,
        ),
        leerPolitica(),
      ]);
      if (esta !== carga) return;
      politica = p;
      lista = desdeCero ? r.requests : unirPendientes(lista, r.requests);
      cursor = r.next_cursor;
      pintar();
    } catch (e) {
      if (esta !== carga) return;
      mostrarError(elError, e, t, op.contacto?.());
    } finally {
      if (esta === carga) {
        elMas.disabled = false;
        raiz.dataset["listo"] = "1";
      }
    }
  }

  /**
   * El artículo de cada solicitud: mientras no cambie, el mismo en cada repintado, para no perder el
   * motivo escrito ni el PDF elegido.
   */
  const rows = new Map<string, { key: string; art: HTMLElement }>();
  /**
   * Lo que un artículo leyó y le falló (el título de una revisión, el estado para «Poner en vigor»): el
   * siguiente repintado que lo reutiliza lo vuelve a leer, sin rehacer el artículo (que perdería lo
   * escrito).
   */
  const reintentos = new WeakMap<HTMLElement, (() => void)[]>();
  const reintentarLuego = (art: HTMLElement, tarea: () => Promise<void>): void => {
    const lista = reintentos.get(art) ?? [];
    lista.push(() => {
      encolar(tarea);
    });
    reintentos.set(art, lista);
  };

  function pintar(): void {
    const arts = lista.map((s) => {
      const key = JSON.stringify([s, propietario]);
      let row = rows.get(s.request_id);
      if (row?.key !== key) {
        row = { key, art: solicitud(vistaSolicitud(s, t)) };
        rows.set(s.request_id, row);
      } else {
        const pendientes = reintentos.get(row.art);
        reintentos.delete(row.art);
        for (const r of pendientes ?? []) r();
      }
      return row.art;
    });
    // Las que ya no están en la lista se olvidan: el mapa no crece con la sesión.
    const vivas = new Set(lista.map((s) => s.request_id));
    for (const id of rows.keys()) if (!vivas.has(id)) rows.delete(id);
    elLista.replaceChildren(...arts);
    elAviso.textContent = lista.length === 0 ? t.page.noPending : "";
    elMas.hidden = cursor === null;
  }

  function solicitud(v: VistaSolicitud): HTMLElement {
    const art = elemento("article");
    art.className = "solicitud";
    art.dataset["solicitud"] = v.request_id;

    const h = elemento("h3");
    h.append(elemento("bdi", v.conjunto ?? t.page.unnamedSet), " ", elemento("code", v.request_id));
    const datos = elemento("dl");
    // Sin quién lo pidió (MAE no lo dice), no se pinta un «Pedida por» vacío.
    if (v.solicitante !== "")
      datos.append(elemento("dt", t.page.requestedBy), elemento("dd", v.solicitante));
    const cuando = elemento("dd");
    cuando.append(hora(v.solicitada, t));
    datos.append(elemento("dt", t.page.date), cuando);
    if (v.motivo !== null) datos.append(elemento("dt", t.request.reason), elemento("dd", v.motivo));
    if (v.espera.length > 0)
      datos.append(elemento("dt", t.page.waitsFor), elemento("dd", v.espera.join("; ")));

    const error = elemento("p");
    error.className = "solicitud-error";
    error.setAttribute("role", "alert");
    const formulario = elemento("div");
    formulario.className = "solicitud-acto";
    formulario.hidden = true;

    const tabla = elemento("table");
    const cabeza = elemento("tr");
    const c = t.page.columns;
    for (const columna of [c.code, c.status, c.waitsFor, c.actions, c.pdf])
      cabeza.append(elemento("th", columna));
    tabla.append(elemento("thead"), elemento("tbody"));
    tabla.tHead?.append(cabeza);
    for (const f of v.filas) {
      const tr = elemento("tr");
      tr.dataset["revision"] = f.revision_id;
      const codigo = elemento("td", f.codigo ?? t.page.noCode);
      codigo.title = f.node_id;
      const sobre = f.codigo ?? f.revision_id;
      if (op.hrefRevision !== undefined) {
        const titulo = elemento("bdi", titulos.get(f.revision_id) ?? "");
        titulo.className = "titulo-revision";
        const leer = elemento("a", t.page.readRevision);
        leer.className = "leer-revision";
        leer.href = op.hrefRevision(f.node_id, f.revision_id);
        leer.setAttribute("aria-label", t.page.on(t.page.readRevision, sobre));
        const bloque = elemento("div");
        bloque.append(titulo);
        const enlace = elemento("div");
        enlace.append(leer);
        codigo.append(bloque, enlace);
        const leerTitulo = async (): Promise<void> => {
          if (!art.isConnected) return;
          let leido = titulos.get(f.revision_id);
          if (leido === undefined) {
            try {
              leido = await llamarTituloRevision(op.kb, f.node_id, f.revision_id, pedir);
            } catch {
              reintentarLuego(art, leerTitulo);
              return;
            }
            titulos.set(f.revision_id, leido);
          }
          titulo.textContent = leido;
        };
        encolar(leerTitulo);
      }
      if (f.codigo === null && propietario) {
        const poner = elemento("button", t.page.setCode);
        poner.type = "button";
        poner.dataset["accion"] = "codigo";
        poner.setAttribute("aria-label", t.page.on(t.page.setCode, sobre));
        poner.addEventListener("click", () => {
          abrirCodigo(sobre, f.node_id);
        });
        codigo.append(poner);
      }
      const actos = elemento("td");
      actos.className = "actos";
      for (const a of f.acciones) actos.append(boton(a, sobre, f.revision_id, f.node_id), " ");
      const pdf = elemento("td");
      pdf.className = "pdf";
      for (const a of f.adjuntos)
        pdf.append(botonAdjunto(a, sobre, f.revision_id, f.node_id, f.condicion), " ");
      tr.append(
        codigo,
        elemento("td", f.etiqueta),
        elemento("td", f.espera.join("; ")),
        actos,
        pdf,
      );
      tabla.tBodies[0]?.append(tr);
    }

    const pie = elemento("p");
    for (const a of v.acciones) pie.append(boton(a, v.conjunto ?? v.request_id, null, null));

    art.append(h, datos, tabla, pie, formulario, error);

    // Aprobada entera: «Poner en vigor», solo si cada documento espera ese acto y no otra cosa (su PDF
    // firmado, por ejemplo): kb/review.status.
    const pendiente = lista.find((s) => s.request_id === v.request_id);
    if (pendiente !== undefined && todoAprobado(pendiente)) {
      /** Lo que dijo la última lectura fallida del estado: se quita al salir bien, nada más. */
      let falloDicho: string | null = null;
      const leerEstado = async (): Promise<void> => {
        try {
          for (const r of pendiente.revisions) {
            if (!art.isConnected) return;
            const estado = await llamarRevision(
              "kb/review.status",
              { kb_id: op.kb, node_id: r.node_id },
              pedir,
            );
            if (!esperaEntradaEnVigor(estado, v.request_id)) return;
          }
        } catch (e) {
          mostrarError(error, e, t, op.contacto?.());
          falloDicho = error.textContent;
          reintentarLuego(art, leerEstado);
          return;
        }
        if (falloDicho !== null && error.textContent === falloDicho) error.replaceChildren();
        pie.prepend(boton("publicar", v.conjunto ?? v.request_id, null, null), " ");
      };
      encolar(leerEstado);
    }

    // Cada formulario que se abre lleva su número: lo que llega tarde para uno que otro ya sustituyó
    // (la lectura de la revisión antes de aprobar) no se pinta.
    let abierto = 0;

    return art;

    function boton(
      a: Accion,
      sobre: string,
      revision: string | null,
      nodo: string | null,
    ): HTMLButtonElement {
      const b = elemento("button", t.page.actions[a]);
      b.type = "button";
      b.dataset["accion"] = a;
      b.setAttribute("aria-label", t.page.on(t.page.actions[a], sobre));
      b.addEventListener("click", () => {
        if (a === "aprobar" && revision !== null && nodo !== null)
          leerYAprobar(sobre, revision, nodo);
        else abrir(a, sobre, revision);
      });
      return b;
    }

    function botonAdjunto(
      a: AccionAdjunto,
      sobre: string,
      revision: string,
      nodo: string,
      condicion: Condicion,
    ): HTMLButtonElement {
      const b = elemento("button", t.page.attachmentActions[a]);
      b.type = "button";
      b.dataset["adjunto"] = a;
      b.setAttribute("aria-label", t.page.on(t.page.attachmentActions[a], sobre));
      b.addEventListener("click", () => {
        if (a === "anular")
          abrirAnular(sobre, revision, condicion === "en_revision" ? "rendered_pdf" : "signed_pdf");
        else abrirSubida(a, sobre, revision, nodo);
      });
      return b;
    }

    /** El botón «Cancelar» de un formulario: lo cierra. */
    function botonCancelar(): HTMLButtonElement {
      const c = elemento("button", t.request.cancel);
      c.type = "button";
      c.addEventListener("click", () => {
        abierto++;
        formulario.hidden = true;
        formulario.replaceChildren();
      });
      return c;
    }

    /**
     * Quieto mientras se manda algo: los botones de la solicitud y los campos del formulario. Devuelve
     * cómo volver a dejarlos como estaban.
     */
    function ocupar(): () => void {
      const quietos = [
        ...art.querySelectorAll<HTMLButtonElement | HTMLInputElement | HTMLSelectElement>(
          "button, input, select, textarea",
        ),
      ].filter((e) => !e.disabled);
      for (const e of quietos) e.disabled = true;
      return () => {
        for (const e of quietos) e.disabled = false;
      };
    }

    /** Hecho: se dice cuando ya está la lista nueva (cargar no lanza: su error lo muestra). */
    async function hecho(texto: string): Promise<void> {
      // Tras un acto, su artículo se rehace aunque la solicitud venga igual (un PDF no la cambia).
      rows.delete(v.request_id);
      await cargar(true);
      elEstado.textContent = t.page.done(texto);
    }

    /**
     * Aprobar: antes, la revisión (kb/query.get) y la huella de su PDF vigente, que la confirmación
     * muestra y la aprobación lleva. Si no se puede leer, no se aprueba.
     */
    function leerYAprobar(sobre: string, revision: string, nodo: string): void {
      const este = ++abierto;
      error.replaceChildren();
      const leyendo = elemento("p", t.page.reading);
      formulario.replaceChildren(leyendo, botonCancelar());
      formulario.hidden = false;
      void llamarConsultaRevision(op.kb, nodo, revision, pedir).then(
        (r) => {
          if (este !== abierto) return;
          const huella = huellaParaAprobar(r);
          const nota = elemento("p", textoAprobacion(huella, t));
          nota.className = "aprobacion-pdf";
          if (huella !== null) nota.title = huella;
          abrir("aprobar", sobre, revision, nota, huella);
        },
        (e: unknown) => {
          if (este !== abierto) return;
          formulario.hidden = true;
          formulario.replaceChildren();
          mostrarError(error, e, t, op.contacto?.());
        },
      );
    }

    /**
     * El acto, a confirmar: con su motivo (obligatorio) o su comentario (opcional), si lo lleva. Al
     * aprobar, `nota` dice qué PDF se aprueba y `huella` es la suya.
     */
    function abrir(
      a: Accion,
      sobre: string,
      revision: string | null,
      nota: HTMLElement | null = null,
      huella: string | null = null,
    ): void {
      abierto++;
      error.replaceChildren();
      const entrada = ACCIONES[a].entrada;
      const confirmar = elemento("button", t.page.confirm(t.page.actions[a], sobre));
      confirmar.type = "button";
      const cancelar = elemento("button", t.request.cancel);
      cancelar.type = "button";
      const partes: HTMLElement[] = [];
      let texto: HTMLTextAreaElement | HTMLInputElement | null = null;
      if (a === "publicar") {
        const que = elemento("p", t.page.enterIntoForceNote);
        que.className = "nota";
        partes.push(que);
      } else if (entrada !== null) {
        texto = elemento("textarea");
        texto.id = `texto-${v.request_id}`;
        texto.setAttribute(UNSENT_TEXT_ATTR, "");
        texto.rows = 3;
        if (entrada === "motivo") texto.required = true;
        const etiqueta = elemento(
          "label",
          entrada === "motivo" ? t.page.reasonRequired : t.page.commentOptional,
        );
        etiqueta.htmlFor = texto.id;
        partes.push(etiqueta, texto);
        const campo = texto;
        const comprobar = (): void => {
          confirmar.disabled = entrada === "motivo" && campo.value.trim() === "";
        };
        campo.addEventListener("input", comprobar);
        comprobar();
      }
      confirmar.addEventListener("click", () => {
        const pedido = actoDe(a, op.kb, v.request_id, revision, texto?.value ?? "", huella);
        if (pedido === null) {
          error.textContent = t.page.missingReason;
          return;
        }
        elEstado.replaceChildren();
        confirmar.disabled = true;
        cancelar.disabled = true;
        void mandar(pedido, pedir).then(
          () => hecho(`${t.page.actions[a]} ${sobre}`),
          (e: unknown) => {
            if (e instanceof ErrorRevision && esBloqueoSuave(e.kind) && a !== "retirar") {
              const kind = e.kind;
              // Si MAE dice si se puede reconocer (#1330), vale eso, sin leer la política otra vez.
              void seOfreceExcepcion(e.datos, a, releerPolitica).then((seOfrece) => {
                if (seOfrece) pedirExcepcion(a, sobre, pedido, new Set([kind]), "");
                else sinExcepcion(t, error, formulario, kind, cancelar);
              });
              return;
            }
            mostrarError(error, e, t, op.contacto?.());
            confirmar.disabled = false;
            cancelar.disabled = false;
          },
        );
      });
      cancelar.addEventListener("click", () => {
        formulario.hidden = true;
        formulario.replaceChildren();
      });
      formulario.replaceChildren(
        ...(nota === null ? [] : [nota]),
        ...partes,
        confirmar,
        " ",
        cancelar,
      );
      formulario.hidden = false;
      (texto ?? confirmar).focus();
    }

    /**
     * El código de un documento sin él (kb/review.set_code, del propietario): con la forma de un código de documento y un
     * prefijo de la política. Que esté libre lo dice el demonio.
     */
    function abrirCodigo(sobre: string, nodo: string): void {
      abierto++;
      error.replaceChildren();
      const prefijos = politica?.code_prefixes ?? [];
      const campo = elemento("input");
      campo.type = "text";
      campo.id = `codigo-${v.request_id}`;
      campo.autocomplete = "off";
      campo.setAttribute(UNSENT_TEXT_ATTR, "");
      const etiqueta = elemento("label", t.page.codeLabel);
      etiqueta.htmlFor = campo.id;
      const ayuda = elemento("p", t.page.codeHelp(prefijos.join(", ")));
      ayuda.className = "nota";
      const confirmar = elemento("button", t.page.confirm(t.page.setCode, sobre));
      confirmar.type = "button";
      const comprobar = (): void => {
        confirmar.disabled = campo.value.trim() === "";
      };
      campo.addEventListener("input", comprobar);
      comprobar();
      confirmar.addEventListener("click", () => {
        const params = codigoDe(op.kb, nodo, campo.value, prefijos);
        if (params === null) {
          error.textContent = t.page.badCode;
          return;
        }
        elEstado.replaceChildren();
        error.replaceChildren();
        const soltar = ocupar();
        void llamarRevision("kb/review.set_code", params, pedir).then(
          async () => {
            await hecho(`${t.page.setCode} ${params.doc_code}`);
            soltar();
          },
          (e: unknown) => {
            soltar();
            mostrarError(error, e, t, op.contacto?.());
          },
        );
      });
      formulario.replaceChildren(etiqueta, " ", campo, ayuda, confirmar, " ", botonCancelar());
      formulario.hidden = false;
      campo.focus();
    }

    /**
     * El bloqueo suave (MAE PR-5): el acto se negó porque quien actúa es autor, o no se sabe quiénes
     * son los autores. Se dice, y se puede hacer igual con un motivo (obligatorio), que queda
     * registrado. Si al volver a mandarlo sale el otro bloqueo, se pide otra vez, con el motivo puesto.
     */
    function pedirExcepcion(
      a: Accion,
      sobre: string,
      pedido: ActoPedido,
      bloqueos: ReadonlySet<BloqueoSuave>,
      motivoAntes: string,
    ): void {
      error.replaceChildren();
      const avisos = [...bloqueos].map((b) => elemento("p", t.page.blockWarnings[b]));
      for (const p of avisos) p.className = "aviso-bloqueo";
      const texto = elemento("textarea");
      texto.id = `excepcion-${v.request_id}`;
      texto.setAttribute(UNSENT_TEXT_ATTR, "");
      texto.rows = 3;
      texto.required = true;
      texto.value = motivoAntes;
      const etiqueta = elemento("label", t.page.overrideReason);
      etiqueta.htmlFor = texto.id;
      const igual = elemento("button", t.page.anyway(t.page.actions[a], sobre));
      igual.type = "button";
      const cancelar = elemento("button", t.request.cancel);
      cancelar.type = "button";
      const comprobar = (): void => {
        igual.disabled = texto.value.trim() === "";
      };
      texto.addEventListener("input", comprobar);
      comprobar();
      igual.addEventListener("click", () => {
        const r = conReconocimiento(pedido, bloqueos, texto.value, t);
        if (!r.ok) {
          error.textContent = r.error;
          return;
        }
        igual.disabled = true;
        cancelar.disabled = true;
        void mandar(r.pedido, pedir).then(
          () => hecho(`${t.page.actions[a]} ${sobre}`),
          (e: unknown) => {
            if (
              e instanceof ErrorRevision &&
              esBloqueoSuave(e.kind) &&
              !bloqueos.has(e.kind) &&
              reconocibleSegunMae(e.datos) !== false
            ) {
              pedirExcepcion(a, sobre, pedido, new Set([...bloqueos, e.kind]), texto.value);
              return;
            }
            // Reconocido y negado otra vez por lo mismo: la KB lo prohíbe sin excepción (el
            // interruptor se encendió después de leer la política, o no se pudo leer).
            if (e instanceof ErrorRevision && esBloqueoSuave(e.kind)) {
              sinExcepcion(t, error, formulario, e.kind, cancelar);
              return;
            }
            mostrarError(error, e, t, op.contacto?.());
            // MAE lo negó por otra cosa que el freno (su kind: una persona, un acto, no estar en la
            // lista…): hacerlo igual daría lo mismo, y no se ofrece otra vez; solo «Cancelar». Sin
            // kind (sin conexión, sin respuesta), se puede intentar de nuevo.
            if (negativaDelDemonio(e)) {
              formulario.replaceChildren(cancelar);
              cancelar.disabled = false;
              cancelar.focus();
              return;
            }
            igual.disabled = false;
            cancelar.disabled = false;
          },
        );
      });
      cancelar.addEventListener("click", () => {
        formulario.hidden = true;
        formulario.replaceChildren();
      });
      formulario.replaceChildren(...avisos, etiqueta, texto, igual, " ", cancelar);
      formulario.hidden = false;
      texto.focus();
    }

    /**
     * Subir un PDF (el de la revisión, o el firmado): se elige el fichero (hasta MAX_PDF_BYTES) y se
     * confirma. El de la revisión declara su fuente congelada, la de kb/review.status.
     */
    function abrirSubida(
      a: Exclude<AccionAdjunto, "anular">,
      sobre: string,
      revision: string,
      nodo: string,
    ): void {
      abierto++;
      error.replaceChildren();
      const fichero = elemento("input");
      fichero.type = "file";
      fichero.accept = "application/pdf";
      fichero.id = `pdf-${v.request_id}`;
      const etiqueta = elemento(
        "label",
        a === "pdf_revision"
          ? t.page.attachmentKinds.rendered_pdf
          : t.page.attachmentKinds.signed_pdf,
      );
      etiqueta.htmlFor = fichero.id;
      const aviso = elemento("p");
      aviso.className = "subida-aviso";
      const progreso = elemento("p");
      progreso.className = "subida-progreso";
      progreso.setAttribute("role", "status");
      const confirmar = elemento("button", t.page.confirm(t.page.attachmentActions[a], sobre));
      confirmar.type = "button";
      // El PDF de la revisión, solo si su texto congelado pasa la revisión previa (pre-export.ts).
      const previa = elemento("div");
      previa.className = "revision-previa";
      previa.setAttribute("aria-live", "polite");
      let previaPasa = a !== "pdf_revision";
      const comprobar = (): File | null => {
        const f = fichero.files?.[0] ?? null;
        const mal = f === null ? null : errorDePdf(f.size, t);
        aviso.textContent = mal ?? "";
        confirmar.disabled = f === null || mal !== null || !previaPasa;
        return f === null || mal !== null || !previaPasa ? null : f;
      };
      if (a === "pdf_revision") {
        const este = abierto;
        previa.textContent = t.page.preExport.checking;
        const leer = op.leer;
        void runPreExport({
          frozen: async () =>
            (await llamarConsultaRevisionEntera(op.kb, nodo, revision, pedir)).result,
          ...(leer === undefined ? {} : { titles: () => leer("kb/query.titles", {}) }),
          highlightLanguages: async () =>
            readHighlightLanguages(
              await postRpc(
                RUTA_CONSULTA_REVISION,
                "kb/query.capabilities",
                rpcRequest("kb/query.capabilities", { kb_id: op.kb }),
                pedir,
              ),
              op.kb,
            ),
        }).then(
          (hallazgos) => {
            if (este !== abierto) return;
            pintarPrevia(previa, hallazgos, t);
            previaPasa = !blocksPdf(hallazgos);
            comprobar();
          },
          (e: unknown) => {
            if (este !== abierto) return;
            previa.replaceChildren(elemento("p", t.page.preExport.failed));
            mostrarError(error, e, t, op.contacto?.());
          },
        );
      }
      fichero.addEventListener("change", comprobar);
      comprobar();
      confirmar.addEventListener("click", () => {
        const f = comprobar();
        if (f === null) return;
        elEstado.replaceChildren();
        error.replaceChildren();
        const soltar = ocupar();
        progreso.textContent = t.page.uploading;
        void subir(a, revision, nodo, f).then(
          async (hechoYa) => {
            progreso.textContent = "";
            // Si la lista nueva no llega (su error se muestra), la de antes vuelve a poder usarse.
            if (hechoYa) await hecho(`${t.page.attachmentActions[a]} ${sobre}`);
            else error.textContent = t.page.sourceNotDeclarable;
            soltar();
          },
          (e: unknown) => {
            progreso.textContent = "";
            soltar();
            mostrarError(error, e, t, op.contacto?.());
          },
        );
      });
      formulario.replaceChildren(
        etiqueta,
        " ",
        fichero,
        aviso,
        previa,
        progreso,
        confirmar,
        " ",
        botonCancelar(),
      );
      formulario.hidden = false;
      fichero.focus();
    }

    /**
     * Sube `f` y lo une a la revisión. false si no se pudo declarar la fuente (la revisión no estaba
     * en kb/review.status): entonces no se sube nada.
     */
    async function subir(
      a: Exclude<AccionAdjunto, "anular">,
      revision: string,
      nodo: string,
      f: File,
    ): Promise<boolean> {
      if (a === "pdf_revision") {
        const estado = await llamarRevision(
          "kb/review.status",
          { kb_id: op.kb, node_id: nodo },
          pedir,
        );
        const fuente = fuenteDeRevision(estado, revision);
        if (fuente === null) return false;
        const s = await subirPdf(op.kb, new Uint8Array(await f.arrayBuffer()), pedir);
        await llamarRevision(
          "kb/review.attach_rendered_pdf",
          { kb_id: op.kb, revision_id: revision, blob_sha256: s.sha256, source_sha256: fuente },
          pedir,
        );
        return true;
      }
      const s = await subirPdf(op.kb, new Uint8Array(await f.arrayBuffer()), pedir);
      await llamarRevision(
        "kb/review.attach_signed_pdf",
        { kb_id: op.kb, revision_id: revision, blob_sha256: s.sha256 },
        pedir,
      );
      return true;
    }

    /** Anular un adjunto puesto por error: cuál (el PDF de la revisión o el firmado) y por qué. */
    function abrirAnular(sobre: string, revision: string, porOmision: TipoAdjuntoEditor): void {
      abierto++;
      error.replaceChildren();
      const tipo = elemento("select");
      tipo.id = `anular-tipo-${v.request_id}`;
      for (const [k, nombre] of Object.entries(t.page.attachmentKinds)) {
        const o = elemento("option", nombre);
        o.value = k;
        tipo.append(o);
      }
      tipo.value = porOmision;
      const etiquetaTipo = elemento("label", t.page.attachment);
      etiquetaTipo.htmlFor = tipo.id;
      const motivo = elemento("textarea");
      motivo.id = `anular-motivo-${v.request_id}`;
      motivo.setAttribute(UNSENT_TEXT_ATTR, "");
      motivo.rows = 3;
      motivo.required = true;
      const etiquetaMotivo = elemento("label", t.page.reasonRequired);
      etiquetaMotivo.htmlFor = motivo.id;
      const confirmar = elemento("button", t.page.confirm(t.page.attachmentActions.anular, sobre));
      confirmar.type = "button";
      const comprobar = (): void => {
        confirmar.disabled = motivo.value.trim() === "";
      };
      motivo.addEventListener("input", comprobar);
      comprobar();
      confirmar.addEventListener("click", () => {
        const params = anulacionDe(op.kb, revision, tipo.value as TipoAdjuntoEditor, motivo.value);
        if (params === null) {
          error.textContent = t.page.missingReason;
          return;
        }
        elEstado.replaceChildren();
        error.replaceChildren();
        const soltar = ocupar();
        void llamarRevision("kb/review.annul_attachment", params, pedir).then(
          async () => {
            await hecho(`${t.page.attachmentActions.anular} ${sobre}`);
            soltar();
          },
          (e: unknown) => {
            soltar();
            mostrarError(error, e, t, op.contacto?.());
          },
        );
      });
      formulario.replaceChildren(
        etiquetaTipo,
        " ",
        tipo,
        etiquetaMotivo,
        motivo,
        confirmar,
        " ",
        botonCancelar(),
      );
      formulario.hidden = false;
      tipo.focus();
    }
  }

  elMas.addEventListener("click", () => {
    void cargar(false);
  });
  return {
    cargada: cargar(true),
    desmontar(): void {
      desmontada = true;
      carga++;
    },
  };
}

// --- La lista maestra y la historia de una solicitud ---------------------------------------------
// Dos vistas de solo lectura, cada una con su montaje: la lista maestra (kb/review.in_force, página a
// página con «Más»; el CSV y la impresión, con la lista entera) y la historia de una solicitud (los
// eventos de kb/review.events que son suyos; solo para el propietario y el auditor de la KB).

/** Cuánto vive el enlace a un CSV descargado antes de revocarse (la descarga ya empezó). */
const VIDA_ENLACE_CSV_MS = 60_000;

/** Descarga `texto` como el fichero `nombre`: UTF-8 con BOM, para que una hoja de cálculo lo lea bien. */
export function descargarCsv(texto: string, nombre: string): void {
  const bom = new Uint8Array([0xef, 0xbb, 0xbf]);
  const url = URL.createObjectURL(new Blob([bom, texto], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = nombre;
  a.hidden = true;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, VIDA_ENLACE_CSV_MS);
}

/** El elemento `sel` de `raiz` (revision.html): sin él, la página no se puede montar. */
export function buscarEn(raiz: HTMLElement, sel: string): HTMLElement {
  const e = raiz.querySelector<HTMLElement>(sel);
  if (e === null) throw new Error(`revision.html no tiene ${sel}`);
  return e;
}

/** La cabecera de una tabla: una celda por columna. */
export function cabecera(tabla: HTMLTableElement, columnas: readonly string[]): void {
  const tr = tabla.tHead?.rows[0];
  tr?.replaceChildren(...columnas.map((c) => elemento("th", c)));
}

/** La clase de <body> mientras se imprime la lista maestra (estilos.css: solo su tabla). */
const CLASE_IMPRIMIR_LISTA = "imprimir-lista-maestra";

/** Monta la lista maestra (la sección #seccion-en-vigor de `raiz`) y pide su primera página. */
export function montarListaMaestra(
  raiz: HTMLElement,
  op: Omit<OpcionesRevision, "politica">,
): { cargada: Promise<void>; desmontar(): void } {
  const pedir: Pedir = op.pedir ?? ((u, i) => fetch(u, i));
  const t = textosDe(op);
  const buscar = (sel: string): HTMLElement => buscarEn(raiz, sel);
  const seccion = buscar("#seccion-en-vigor");
  const tabla = buscar("#en-vigor") as HTMLTableElement;
  const elError = buscar("#en-vigor-error");
  const elAviso = buscar("#en-vigor-aviso");
  const elMas = buscar("#en-vigor-mas") as HTMLButtonElement;
  const elCsv = buscar("#en-vigor-csv") as HTMLButtonElement;
  const elImprimir = buscar("#en-vigor-imprimir") as HTMLButtonElement;
  // La columna de los actos: solo en la tabla (ni en el CSV ni al imprimir, estilos.css).
  const thActos = elemento("th", t.inForce.actionsColumn);
  thActos.scope = "col";
  thActos.className = "acciones-lista";
  /** La cabecera de la tabla: las columnas de las filas que haya, y la de los actos. */
  const ponerCabecera = (columnas: readonly string[]): void => {
    cabecera(tabla, columnas);
    tabla.tHead?.rows[0]?.append(thActos);
  };
  ponerCabecera(t.inForce.columns);
  // Derogar: el formulario, bajo la tabla, y lo hecho.
  const formulario = elemento("div");
  formulario.id = "en-vigor-derogar";
  formulario.className = "formulario-acto";
  formulario.hidden = true;
  const elHecho = elemento("p");
  elHecho.id = "en-vigor-estado";
  elHecho.setAttribute("role", "status");
  const elErrorActo = elemento("p");
  elErrorActo.id = "en-vigor-error-acto";
  elErrorActo.className = "error";
  elErrorActo.setAttribute("role", "alert");
  tabla.after(formulario, elErrorActo, elHecho);
  ponerTexto(raiz, "#h-en-vigor", t.inForce.heading);
  elCsv.textContent = t.inForce.downloadCsv;
  elCsv.setAttribute("aria-label", t.inForce.downloadCsvLabel);
  elImprimir.textContent = t.inForce.print;
  elImprimir.setAttribute("aria-label", t.inForce.printLabel);
  elMas.textContent = t.page.more;
  elMas.setAttribute("aria-label", t.inForce.moreLabel);

  let filas: FilaEnVigor[] = [];
  let cursor: string | null = null;
  /** Las páginas leídas desde la primera. */
  let paginas = 0;
  let carga = 0;
  /** La vista ya no está: no se lee, ni se descarga o imprime lo que se pidió antes. */
  let desmontada = false;

  /** Una página más (o la primera): false si falló o si otra carga la sustituyó. */
  async function cargar(desdeCero: boolean): Promise<boolean> {
    if (desmontada) return false;
    const esta = ++carga;
    elMas.disabled = true;
    elError.replaceChildren();
    try {
      const r = await llamarRevision(
        "kb/review.in_force",
        { kb_id: op.kb, ...(desdeCero || cursor === null ? {} : { cursor }) },
        pedir,
      );
      if (esta !== carga) return false;
      filas = desdeCero ? r.rows : unirEnVigor(filas, r.rows);
      cursor = r.next_cursor;
      paginas = desdeCero ? 1 : paginas + 1;
      pintar();
      return true;
    } catch (e) {
      if (esta === carga) mostrarError(elError, e, t, op.contacto?.());
      return false;
    } finally {
      if (esta === carga) {
        elMas.disabled = false;
        seccion.dataset["listo"] = "1";
      }
    }
  }

  function pintar(): void {
    const tbody = tabla.tBodies[0];
    const maestras = filasListaMaestra(filas, t);
    ponerCabecera(columnasListaMaestra(maestras, t));
    const valores = celdasListaMaestra(maestras);
    tbody?.replaceChildren(
      ...maestras.map((f, i) => {
        const tr = elemento("tr");
        tr.dataset["revision"] = f.revision_id;
        const celdas = (valores[i] ?? []).map((c) => elemento("td", c));
        const desde = celdas[4];
        if (desde !== undefined) desde.replaceChildren(hora(f.desde, t));
        const actos = elemento("td");
        actos.className = "acciones-lista";
        if (filas[i]?.state === "in_force")
          actos.append(botonDerogar(f.node_id, f.codigo, f.rev, f.titulo));
        tr.append(...celdas, actos);
        return tr;
      }),
    );
    elAviso.textContent = filas.length === 0 ? t.inForce.none : "";
    elMas.hidden = cursor === null;
  }

  /**
   * Las páginas que faltan (hasta MAX_PAGINAS en total; sin ninguna aún, desde la primera): true si
   * la lista quedó entera.
   */
  async function completar(): Promise<boolean> {
    if (paginas === 0 && !(await cargar(true))) return false;
    while (cursor !== null && paginas < MAX_PAGINAS) if (!(await cargar(false))) return false;
    if (cursor !== null) {
      elError.textContent = t.inForce.tooManyPages(MAX_PAGINAS);
      return false;
    }
    return true;
  }

  /** `hacer`, con la lista entera y los botones quietos mientras se completa. */
  function conLaListaEntera(hacer: () => void): void {
    elCsv.disabled = true;
    elImprimir.disabled = true;
    void completar().then((entera) => {
      elCsv.disabled = false;
      elImprimir.disabled = false;
      if (entera && !desmontada) hacer();
    });
  }

  // Cada formulario que se abre lleva su número: lo que llega tarde para uno cerrado no se pinta.
  let abierto = 0;

  function cerrar(): void {
    abierto++;
    formulario.hidden = true;
    formulario.replaceChildren();
  }

  /**
   * Mientras va una derogación: quietos los «Derogar» de todas las filas y los campos del formulario,
   * para que nada abra otro formulario (su respuesta se perdería: hecha, la fila seguiría en la lista)
   * ni cambie el motivo de lo que ya se mandó. Devuelve cómo soltarlos.
   */
  let mandando = false;
  function quietos(): () => void {
    mandando = true;
    const es = [
      ...tabla.querySelectorAll<HTMLButtonElement>(".acciones-lista button"),
      ...formulario.querySelectorAll<HTMLButtonElement | HTMLTextAreaElement>("button, textarea"),
    ].filter((e) => !e.disabled);
    for (const e of es) e.disabled = true;
    return () => {
      mandando = false;
      for (const e of es) e.disabled = false;
    };
  }

  function botonDerogar(
    nodo: string,
    codigo: string,
    rev: string,
    titulo: string,
  ): HTMLButtonElement {
    const b = elemento("button", t.inForce.derogate);
    b.type = "button";
    b.dataset["accion"] = "derogar";
    b.setAttribute("aria-label", t.page.on(t.inForce.derogate, codigo));
    b.disabled = mandando;
    b.addEventListener("click", () => {
      if (!mandando) abrirDerogar(nodo, codigo, rev, titulo);
    });
    return b;
  }

  /** Lo hecho: la lista otra vez desde el principio (sin la fila derogada), y se dice. */
  async function derogado(codigo: string): Promise<void> {
    cerrar();
    await cargar(true);
    elHecho.textContent = t.page.done(`${t.inForce.derogate} ${codigo}`);
  }

  /** La política de la KB de ahora (null si no se puede leer), para tras una negativa al derogar. */
  const leerPoliticaAhora = (): Promise<Politica | null> =>
    llamarRevision("kb/review.policy", { kb_id: op.kb }, pedir).then(
      (r) => r.policy,
      () => null,
    );

  /**
   * Derogar: qué documento (código, revisión, título), que tiene efecto al confirmar, y su motivo
   * (obligatorio). El demonio decide quién puede: su negativa se muestra; el bloqueo suave (autor, o
   * autores no establecidos) se puede pasar con otro motivo, que queda registrado.
   */
  function abrirDerogar(nodo: string, codigo: string, rev: string, titulo: string): void {
    const este = ++abierto;
    elErrorActo.replaceChildren();
    elHecho.textContent = "";
    const que = elemento("p", t.inForce.derogateWhat(codigo, rev, titulo));
    const ahora = elemento("p", t.inForce.derogateNow);
    ahora.className = "nota";
    const texto = elemento("textarea");
    texto.id = "derogar-motivo";
    texto.setAttribute(UNSENT_TEXT_ATTR, "");
    texto.rows = 3;
    texto.required = true;
    const etiqueta = elemento("label", t.page.reasonRequired);
    etiqueta.htmlFor = texto.id;
    const confirmar = elemento("button", t.page.confirm(t.inForce.derogate, codigo));
    confirmar.type = "button";
    const cancelar = elemento("button", t.request.cancel);
    cancelar.type = "button";
    const comprobar = (): void => {
      confirmar.disabled = texto.value.trim() === "";
    };
    texto.addEventListener("input", comprobar);
    comprobar();
    confirmar.addEventListener("click", () => {
      const pedido = derogacionDe(op.kb, nodo, texto.value, new Date());
      if (pedido === null) {
        elErrorActo.textContent = t.page.missingReason;
        return;
      }
      const soltar = quietos();
      // El motivo que se mandó: el de la excepción, si la hay, va con este mismo.
      const enviado = pedido.params.reason;
      void mandar(pedido, pedir).then(
        () => {
          soltar();
          return este === abierto ? derogado(codigo) : undefined;
        },
        (e: unknown) => {
          if (este === abierto && e instanceof ErrorRevision && esBloqueoSuave(e.kind)) {
            const kind = e.kind;
            // Quietos hasta saber si se ofrece: puede que haya que leer la política.
            void seOfreceExcepcion(e.datos, "derogar", leerPoliticaAhora).then((seOfrece) => {
              soltar();
              if (este !== abierto) return;
              if (seOfrece) pedirExcepcion(nodo, codigo, enviado, new Set([kind]), "");
              else sinExcepcion(t, elErrorActo, formulario, kind, cancelar);
            });
            return;
          }
          soltar();
          if (este !== abierto) return;
          mostrarError(elErrorActo, e, t, op.contacto?.());
        },
      );
    });
    cancelar.addEventListener("click", cerrar);
    formulario.replaceChildren(que, ahora, etiqueta, texto, confirmar, " ", cancelar);
    formulario.hidden = false;
    texto.focus();
  }

  /**
   * El bloqueo suave al derogar: se dice, y se puede derogar igual con un motivo de la excepción. La
   * derogación se compone otra vez al mandarla, con la hora de ese momento.
   */
  function pedirExcepcion(
    nodo: string,
    codigo: string,
    motivo: string,
    bloqueos: ReadonlySet<BloqueoSuave>,
    motivoAntes: string,
  ): void {
    const este = ++abierto;
    elErrorActo.replaceChildren();
    const avisos = [...bloqueos].map((b) => elemento("p", t.page.blockWarnings[b]));
    for (const p of avisos) p.className = "aviso-bloqueo";
    const texto = elemento("textarea");
    texto.id = "derogar-excepcion";
    texto.setAttribute(UNSENT_TEXT_ATTR, "");
    texto.rows = 3;
    texto.required = true;
    texto.value = motivoAntes;
    const etiqueta = elemento("label", t.page.overrideReason);
    etiqueta.htmlFor = texto.id;
    const igual = elemento("button", t.page.anyway(t.inForce.derogate, codigo));
    igual.type = "button";
    const cancelar = elemento("button", t.request.cancel);
    cancelar.type = "button";
    const comprobar = (): void => {
      igual.disabled = texto.value.trim() === "";
    };
    texto.addEventListener("input", comprobar);
    comprobar();
    igual.addEventListener("click", () => {
      const pedido = derogacionDe(op.kb, nodo, motivo, new Date());
      const r = pedido === null ? null : conReconocimiento(pedido, bloqueos, texto.value, t);
      if (r === null || !r.ok) {
        elErrorActo.textContent = r === null ? t.page.missingReason : r.error;
        return;
      }
      const soltar = quietos();
      const excepcionEnviada =
        "override_reason" in r.pedido.params ? (r.pedido.params.override_reason ?? "") : "";
      void mandar(r.pedido, pedir).then(
        () => {
          soltar();
          return este === abierto ? derogado(codigo) : undefined;
        },
        (e: unknown) => {
          soltar();
          if (este !== abierto) return;
          if (e instanceof ErrorRevision && esBloqueoSuave(e.kind)) {
            // Negado otra vez por lo reconocido, o por algo que no se puede reconocer: sin excepción.
            if (bloqueos.has(e.kind) || reconocibleSegunMae(e.datos) === false) {
              sinExcepcion(t, elErrorActo, formulario, e.kind, cancelar);
              return;
            }
            pedirExcepcion(nodo, codigo, motivo, new Set([...bloqueos, e.kind]), excepcionEnviada);
            return;
          }
          mostrarError(elErrorActo, e, t, op.contacto?.());
          // Negado por otra cosa que el freno (su kind): hacerlo igual daría lo mismo; solo «Cancelar».
          if (negativaDelDemonio(e)) {
            formulario.replaceChildren(cancelar);
            cancelar.focus();
          }
        },
      );
    });
    cancelar.addEventListener("click", cerrar);
    formulario.replaceChildren(...avisos, etiqueta, texto, igual, " ", cancelar);
    formulario.hidden = false;
    texto.focus();
  }

  elMas.addEventListener("click", () => {
    void cargar(false);
  });
  elCsv.addEventListener("click", () => {
    conLaListaEntera(() => {
      descargarCsv(
        csvListaMaestra(filasListaMaestra(filas, CSV_TEXT), CSV_TEXT),
        nombreCsv("lista-maestra", op.kb),
      );
    });
  });
  const trasImprimir = (): void => {
    document.body.classList.remove(CLASE_IMPRIMIR_LISTA);
  };
  elImprimir.addEventListener("click", () => {
    conLaListaEntera(() => {
      document.body.classList.add(CLASE_IMPRIMIR_LISTA);
      addEventListener("afterprint", trasImprimir, { once: true });
      print();
    });
  });
  return {
    cargada: cargar(true).then(() => undefined),
    desmontar(): void {
      desmontada = true;
      carga++;
      removeEventListener("afterprint", trasImprimir);
      trasImprimir();
    },
  };
}

/**
 * Monta la historia de una solicitud, o el registro entero de la KB si no se escribe ninguna (la
 * sección #seccion-historia de `raiz`): pide al enviarla.
 */
export function montarHistoria(
  raiz: HTMLElement,
  op: Omit<OpcionesRevision, "politica">,
): { desmontar(): void } {
  const pedir: Pedir = op.pedir ?? ((u, i) => fetch(u, i));
  const t = textosDe(op);
  const buscar = (sel: string): HTMLElement => buscarEn(raiz, sel);
  const seccion = buscar("#seccion-historia");
  const form = buscar("#historia-form") as HTMLFormElement;
  const entrada = buscar("#historia-solicitud") as HTMLInputElement;
  const tabla = buscar("#historia") as HTMLTableElement;
  const elError = buscar("#historia-error");
  const elAviso = buscar("#historia-aviso");
  const elCsv = buscar("#historia-csv") as HTMLButtonElement;
  cabecera(tabla, t.history.columns);
  ponerTexto(raiz, "#h-historia", t.history.heading);
  ponerTexto(raiz, 'label[for="historia-solicitud"]', t.history.requestOptional);
  ponerTexto(raiz, '#historia-form button[type="submit"]', t.history.view);
  elCsv.textContent = t.inForce.downloadCsv;
  elCsv.setAttribute("aria-label", t.history.downloadCsvLabel);

  /** La historia de `request_id` o, si es "", el registro entero. */
  const componer = (
    eventos: readonly EventoExportado[],
    request_id: string,
    textos: RevisionText,
  ): HistoriaSolicitud =>
    request_id === ""
      ? registroDeLaKb(eventos, textos)
      : historiaDeSolicitud(eventos, request_id, textos);

  let historia: {
    request_id: string;
    filas: FilaHistoria[];
    /** Los eventos leídos: el CSV se compone de ellos en español (CSV_TEXT). */
    eventos: EventoExportado[];
  } | null = null;
  let carga = 0;

  async function cargar(request_id: string): Promise<void> {
    const esta = ++carga;
    delete seccion.dataset["listo"];
    elError.replaceChildren();
    elAviso.textContent = "";
    tabla.hidden = true;
    elCsv.hidden = true;
    historia = null;
    try {
      const eventos: EventoExportado[] = [];
      let cursor: string | null = null;
      let paginas = 0;
      do {
        const r: ResultadosRevision["kb/review.events"] = await llamarRevision(
          "kb/review.events",
          { kb_id: op.kb, ...(cursor === null ? {} : { cursor }) },
          pedir,
        );
        if (esta !== carga) return;
        eventos.push(...r.events);
        cursor = r.next_cursor;
        paginas++;
      } while (cursor !== null && paginas < MAX_PAGINAS);
      const h = componer(eventos, request_id, t);
      historia = { request_id, filas: h.filas, eventos: [...eventos] };
      const avisos: string[] = [];
      if (h.filas.length === 0) {
        if (request_id !== "") avisos.push(t.history.none);
        // Con líneas sin leer no se puede decir que la KB no tenga eventos.
        else if (h.omitidos === 0) avisos.push(t.history.wholeNone);
      }
      if (h.omitidos > 0) avisos.push(t.history.unreadable(h.omitidos));
      if (cursor !== null) avisos.push(t.history.partial(MAX_PAGINAS));
      elAviso.textContent = avisos.join(" ");
      tabla.tBodies[0]?.replaceChildren(
        ...h.filas.map((f) => {
          const tr = elemento("tr");
          tr.dataset["seq"] = String(f.seq);
          const celdas = celdasHistoria(f).map((c) => elemento("td", c));
          const cuando = celdas[0];
          if (cuando !== undefined) cuando.replaceChildren(hora(f.hora, t));
          tr.append(...celdas);
          return tr;
        }),
      );
      tabla.hidden = h.filas.length === 0;
      elCsv.hidden = h.filas.length === 0;
    } catch (e) {
      if (esta === carga) mostrarError(elError, e, t, op.contacto?.());
    } finally {
      if (esta === carga) seccion.dataset["listo"] = "1";
    }
  }

  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    void cargar(entrada.value.trim());
  });
  elCsv.addEventListener("click", () => {
    if (historia === null) return;
    descargarCsv(
      csvHistoria(componer(historia.eventos, historia.request_id, CSV_TEXT).filas, CSV_TEXT),
      historia.request_id === ""
        ? nombreCsv("registro-revision", op.kb)
        : nombreCsv("historia", historia.request_id),
    );
  });
  // Con otro número, la lectura en marcha deja de pedir páginas.
  return {
    desmontar(): void {
      carga++;
    },
  };
}
