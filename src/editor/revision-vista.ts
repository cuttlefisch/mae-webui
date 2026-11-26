// SPDX-License-Identifier: GPL-3.0-or-later
// La página de la revisión de una KB (revision.html): las solicitudes pendientes (kb/review.pending,
// página a página con «Más») y, en cada una, los actos que ofrece almacen.ts. Rechazar y retirar
// piden un motivo; revisado admite un comentario; todo acto se confirma antes de mandarse. Tras un
// acto, la lista se vuelve a pedir desde el principio.
//
// Los PDF de cada revisión: en revisión, se adjunta su PDF (kb/review.status da su fuente congelada,
// se sube y se une con kb/review.attach_rendered_pdf); aprobar lee antes la revisión (kb/query.get) y
// aprueba la huella de su PDF vigente, que la confirmación muestra; aprobada, se sube el firmado
// (kb/review.attach_signed_pdf); y uno puesto por error se anula, con su motivo.
//
// Lo que se ofrece es una pista: el demonio decide, y su negativa se muestra siempre (su texto y su
// kind). Todo con textContent: nada de lo que contesta el demonio se lee como marcado.
import {
  ACCIONES,
  ACCIONES_ADJUNTO,
  actoDe,
  AVISOS_BLOQUEO,
  conReconocimiento,
  esBloqueoSuave,
  anulacionDe,
  errorDePdf,
  fuenteDeRevision,
  huellaParaAprobar,
  textoAprobacion,
  textoDeError,
  TIPOS_ADJUNTO,
  unirPendientes,
  vistaSolicitud,
  type Accion,
  type AccionAdjunto,
  type ActoPedido,
  type BloqueoSuave,
  type TipoAdjuntoEditor,
  type VistaSolicitud,
} from "./almacen.ts";
import {
  ErrorRevision,
  llamarConsultaRevision,
  llamarRevision,
  subirPdf,
  type Condicion,
  type Pedir,
  type Politica,
  type Solicitud,
} from "./revisiones.ts";
import {
  celdasHistoria,
  celdasListaMaestra,
  COLUMNAS_HISTORIA,
  COLUMNAS_LISTA_MAESTRA,
  csvHistoria,
  csvListaMaestra,
  filasListaMaestra,
  historiaDeSolicitud,
  MAX_PAGINAS,
  nombreCsv,
  unirEnVigor,
  type FilaHistoria,
} from "./almacen.ts";
import type { EventoExportado, FilaEnVigor, ResultadosRevision } from "./revisiones.ts";

export interface OpcionesRevision {
  kb: string;
  /** Por dónde van las peticiones (por omisión, fetch al mismo origen). */
  pedir?: Pedir;
  /** La política de la KB, si se conoce: sin ella, «Revisado» no se ofrece. */
  politica?: Politica | null;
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
  }
}

/** Un error en `el`: su texto y, en <code>, su kind (o dónde falló). */
function mostrarError(el: HTMLElement, e: unknown): void {
  const t = textoDeError(e);
  const c = document.createElement("code");
  c.textContent = t.codigo;
  el.replaceChildren(`${t.texto} `, c);
}

function hora(marca: string): HTMLTimeElement {
  const t = document.createElement("time");
  t.dateTime = marca;
  const d = new Date(marca);
  t.textContent = Number.isNaN(d.getTime()) ? marca : d.toLocaleString("es-ES");
  return t;
}

function elemento<K extends keyof HTMLElementTagNameMap>(
  etiqueta: K,
  texto?: string,
): HTMLElementTagNameMap[K] {
  const e = document.createElement(etiqueta);
  if (texto !== undefined) e.textContent = texto;
  return e;
}

/** Monta la página en `raiz` (el <main> de revision.html) y pide la primera página. */
export function montarRevision(
  raiz: HTMLElement,
  op: OpcionesRevision,
): { cargada: Promise<void> } {
  const pedir: Pedir = op.pedir ?? ((u, i) => fetch(u, i));
  const politica = op.politica ?? null;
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

  let lista: Solicitud[] = [];
  let cursor: string | null = null;
  // Cada carga lleva su número: la respuesta de una carga que otra ya sustituyó no se pinta.
  let carga = 0;

  async function cargar(desdeCero: boolean): Promise<void> {
    const esta = ++carga;
    elMas.disabled = true;
    elError.replaceChildren();
    try {
      const r = await llamarRevision(
        "kb/review.pending",
        { kb_id: op.kb, ...(desdeCero || cursor === null ? {} : { cursor }) },
        pedir,
      );
      if (esta !== carga) return;
      lista = desdeCero ? r.requests : unirPendientes(lista, r.requests);
      cursor = r.next_cursor;
      pintar();
    } catch (e) {
      if (esta !== carga) return;
      mostrarError(elError, e);
    } finally {
      if (esta === carga) {
        elMas.disabled = false;
        raiz.dataset["listo"] = "1";
      }
    }
  }

  function pintar(): void {
    elLista.replaceChildren(...lista.map((s) => solicitud(vistaSolicitud(s, politica))));
    elAviso.textContent = lista.length === 0 ? "No hay solicitudes pendientes en esta KB." : "";
    elMas.hidden = cursor === null;
  }

  function solicitud(v: VistaSolicitud): HTMLElement {
    const art = elemento("article");
    art.className = "solicitud";
    art.dataset["solicitud"] = v.request_id;

    const h = elemento("h3");
    h.append(
      elemento("bdi", v.conjunto ?? "Sin nombre de conjunto"),
      " ",
      elemento("code", v.request_id),
    );
    const datos = elemento("dl");
    datos.append(elemento("dt", "Pedida por"), elemento("dd", v.solicitante));
    const cuando = elemento("dd");
    cuando.append(hora(v.solicitada));
    datos.append(elemento("dt", "Fecha"), cuando);
    if (v.motivo !== null) datos.append(elemento("dt", "Motivo"), elemento("dd", v.motivo));
    if (v.espera.length > 0)
      datos.append(elemento("dt", "Espera a"), elemento("dd", v.espera.join("; ")));

    const error = elemento("p");
    error.className = "solicitud-error";
    error.setAttribute("role", "alert");
    const formulario = elemento("div");
    formulario.className = "solicitud-acto";
    formulario.hidden = true;

    const tabla = elemento("table");
    const cabeza = elemento("tr");
    for (const t of ["Código", "Estado", "Espera a", "Actos", "PDF"])
      cabeza.append(elemento("th", t));
    tabla.append(elemento("thead"), elemento("tbody"));
    tabla.tHead?.append(cabeza);
    for (const f of v.filas) {
      const tr = elemento("tr");
      tr.dataset["revision"] = f.revision_id;
      const codigo = elemento("td", f.codigo ?? "sin código");
      codigo.title = f.node_id;
      const sobre = f.codigo ?? f.revision_id;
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
      const b = elemento("button", ACCIONES[a].texto);
      b.type = "button";
      b.dataset["accion"] = a;
      b.setAttribute("aria-label", `${ACCIONES[a].texto}: ${sobre}`);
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
      const b = elemento("button", ACCIONES_ADJUNTO[a]);
      b.type = "button";
      b.dataset["adjunto"] = a;
      b.setAttribute("aria-label", `${ACCIONES_ADJUNTO[a]}: ${sobre}`);
      b.addEventListener("click", () => {
        if (a === "anular")
          abrirAnular(sobre, revision, condicion === "en_revision" ? "rendered_pdf" : "signed_pdf");
        else abrirSubida(a, sobre, revision, nodo);
      });
      return b;
    }

    /** El botón «Cancelar» de un formulario: lo cierra. */
    function botonCancelar(): HTMLButtonElement {
      const c = elemento("button", "Cancelar");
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
      await cargar(true);
      elEstado.textContent = `Hecho: ${texto}.`;
    }

    /**
     * Aprobar: antes, la revisión (kb/query.get) y la huella de su PDF vigente, que la confirmación
     * muestra y la aprobación lleva. Si no se puede leer, no se aprueba.
     */
    function leerYAprobar(sobre: string, revision: string, nodo: string): void {
      const este = ++abierto;
      error.replaceChildren();
      const leyendo = elemento("p", "Leyendo la revisión…");
      formulario.replaceChildren(leyendo, botonCancelar());
      formulario.hidden = false;
      void llamarConsultaRevision(op.kb, nodo, revision, pedir).then(
        (r) => {
          if (este !== abierto) return;
          const huella = huellaParaAprobar(r);
          const nota = elemento("p", textoAprobacion(huella));
          nota.className = "aprobacion-pdf";
          if (huella !== null) nota.title = huella;
          abrir("aprobar", sobre, revision, nota, huella);
        },
        (e: unknown) => {
          if (este !== abierto) return;
          formulario.hidden = true;
          formulario.replaceChildren();
          mostrarError(error, e);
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
      const confirmar = elemento("button", `Confirmar: ${ACCIONES[a].texto} ${sobre}`);
      confirmar.type = "button";
      const cancelar = elemento("button", "Cancelar");
      cancelar.type = "button";
      const partes: HTMLElement[] = [];
      let texto: HTMLTextAreaElement | null = null;
      if (entrada !== null) {
        texto = elemento("textarea");
        texto.id = `texto-${v.request_id}`;
        texto.rows = 3;
        if (entrada === "motivo") texto.required = true;
        const etiqueta = elemento(
          "label",
          entrada === "motivo" ? "Motivo (obligatorio)" : "Comentario (opcional)",
        );
        etiqueta.htmlFor = texto.id;
        partes.push(etiqueta, texto);
        const t = texto;
        const comprobar = (): void => {
          confirmar.disabled = entrada === "motivo" && t.value.trim() === "";
        };
        t.addEventListener("input", comprobar);
        comprobar();
      }
      confirmar.addEventListener("click", () => {
        const pedido = actoDe(a, op.kb, v.request_id, revision, texto?.value ?? "", huella);
        if (pedido === null) {
          error.textContent = "Falta el motivo.";
          return;
        }
        elEstado.replaceChildren();
        confirmar.disabled = true;
        cancelar.disabled = true;
        void mandar(pedido, pedir).then(
          () => hecho(`${ACCIONES[a].texto} ${sobre}`),
          (e: unknown) => {
            if (e instanceof ErrorRevision && esBloqueoSuave(e.kind) && a !== "retirar") {
              pedirExcepcion(a, sobre, pedido, new Set([e.kind]), "");
              return;
            }
            mostrarError(error, e);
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
      const avisos = [...bloqueos].map((b) => elemento("p", AVISOS_BLOQUEO[b]));
      for (const p of avisos) p.className = "aviso-bloqueo";
      const texto = elemento("textarea");
      texto.id = `excepcion-${v.request_id}`;
      texto.rows = 3;
      texto.required = true;
      texto.value = motivoAntes;
      const etiqueta = elemento("label", "Motivo (obligatorio; queda registrado)");
      etiqueta.htmlFor = texto.id;
      const igual = elemento("button", `${ACCIONES[a].texto} igual: ${sobre}`);
      igual.type = "button";
      const cancelar = elemento("button", "Cancelar");
      cancelar.type = "button";
      const comprobar = (): void => {
        igual.disabled = texto.value.trim() === "";
      };
      texto.addEventListener("input", comprobar);
      comprobar();
      igual.addEventListener("click", () => {
        const r = conReconocimiento(pedido, bloqueos, texto.value);
        if (!r.ok) {
          error.textContent = r.error;
          return;
        }
        igual.disabled = true;
        cancelar.disabled = true;
        void mandar(r.pedido, pedir).then(
          () => hecho(`${ACCIONES[a].texto} ${sobre}`),
          (e: unknown) => {
            if (e instanceof ErrorRevision && esBloqueoSuave(e.kind) && !bloqueos.has(e.kind)) {
              pedirExcepcion(a, sobre, pedido, new Set([...bloqueos, e.kind]), texto.value);
              return;
            }
            mostrarError(error, e);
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
        a === "pdf_revision" ? "PDF de la revisión" : "PDF firmado",
      );
      etiqueta.htmlFor = fichero.id;
      const aviso = elemento("p");
      aviso.className = "subida-aviso";
      const progreso = elemento("p");
      progreso.className = "subida-progreso";
      progreso.setAttribute("role", "status");
      const confirmar = elemento("button", `Confirmar: ${ACCIONES_ADJUNTO[a]} ${sobre}`);
      confirmar.type = "button";
      const comprobar = (): File | null => {
        const f = fichero.files?.[0] ?? null;
        const mal = f === null ? null : errorDePdf(f.size);
        aviso.textContent = mal ?? "";
        confirmar.disabled = f === null || mal !== null;
        return f === null || mal !== null ? null : f;
      };
      fichero.addEventListener("change", comprobar);
      comprobar();
      confirmar.addEventListener("click", () => {
        const f = comprobar();
        if (f === null) return;
        elEstado.replaceChildren();
        error.replaceChildren();
        const soltar = ocupar();
        progreso.textContent = "Subiendo…";
        void subir(a, revision, nodo, f).then(
          async (hechoYa) => {
            progreso.textContent = "";
            // Si la lista nueva no llega (su error se muestra), la de antes vuelve a poder usarse.
            if (hechoYa) await hecho(`${ACCIONES_ADJUNTO[a]} ${sobre}`);
            else
              error.textContent =
                "La revisión no está en el estado del documento: no se puede declarar su fuente.";
            soltar();
          },
          (e: unknown) => {
            progreso.textContent = "";
            soltar();
            mostrarError(error, e);
          },
        );
      });
      formulario.replaceChildren(
        etiqueta,
        " ",
        fichero,
        aviso,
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
      for (const [k, t] of Object.entries(TIPOS_ADJUNTO)) {
        const o = elemento("option", t);
        o.value = k;
        tipo.append(o);
      }
      tipo.value = porOmision;
      const etiquetaTipo = elemento("label", "Adjunto");
      etiquetaTipo.htmlFor = tipo.id;
      const motivo = elemento("textarea");
      motivo.id = `anular-motivo-${v.request_id}`;
      motivo.rows = 3;
      motivo.required = true;
      const etiquetaMotivo = elemento("label", "Motivo (obligatorio)");
      etiquetaMotivo.htmlFor = motivo.id;
      const confirmar = elemento("button", `Confirmar: ${ACCIONES_ADJUNTO.anular} ${sobre}`);
      confirmar.type = "button";
      const comprobar = (): void => {
        confirmar.disabled = motivo.value.trim() === "";
      };
      motivo.addEventListener("input", comprobar);
      comprobar();
      confirmar.addEventListener("click", () => {
        const params = anulacionDe(op.kb, revision, tipo.value as TipoAdjuntoEditor, motivo.value);
        if (params === null) {
          error.textContent = "Falta el motivo.";
          return;
        }
        elEstado.replaceChildren();
        error.replaceChildren();
        const soltar = ocupar();
        void llamarRevision("kb/review.annul_attachment", params, pedir).then(
          async () => {
            await hecho(`${ACCIONES_ADJUNTO.anular} ${sobre}`);
            soltar();
          },
          (e: unknown) => {
            soltar();
            mostrarError(error, e);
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
  return { cargada: cargar(true) };
}

// --- La lista maestra y la historia de una solicitud ---------------------------------------------
// Dos vistas de solo lectura, cada una con su montaje: la lista maestra (kb/review.in_force, página a
// página con «Más»; el CSV y la impresión, con la lista entera) y la historia de una solicitud (los
// eventos de kb/review.events que son suyos; solo para el propietario y el auditor de la KB).

/** Cuánto vive el enlace a un CSV descargado antes de revocarse (la descarga ya empezó). */
const VIDA_ENLACE_CSV_MS = 60_000;

/** Descarga `texto` como el fichero `nombre`: UTF-8 con BOM, para que una hoja de cálculo lo lea bien. */
function descargarCsv(texto: string, nombre: string): void {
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
function buscarEn(raiz: HTMLElement, sel: string): HTMLElement {
  const e = raiz.querySelector<HTMLElement>(sel);
  if (e === null) throw new Error(`revision.html no tiene ${sel}`);
  return e;
}

/** La cabecera de una tabla: una celda por columna. */
function cabecera(tabla: HTMLTableElement, columnas: readonly string[]): void {
  const tr = tabla.tHead?.rows[0];
  tr?.replaceChildren(...columnas.map((c) => elemento("th", c)));
}

/** La clase de <body> mientras se imprime la lista maestra (estilos.css: solo su tabla). */
const CLASE_IMPRIMIR_LISTA = "imprimir-lista-maestra";

/** Monta la lista maestra (la sección #seccion-en-vigor de `raiz`) y pide su primera página. */
export function montarListaMaestra(
  raiz: HTMLElement,
  op: Omit<OpcionesRevision, "politica">,
): { cargada: Promise<void> } {
  const pedir: Pedir = op.pedir ?? ((u, i) => fetch(u, i));
  const buscar = (sel: string): HTMLElement => buscarEn(raiz, sel);
  const seccion = buscar("#seccion-en-vigor");
  const tabla = buscar("#en-vigor") as HTMLTableElement;
  const elError = buscar("#en-vigor-error");
  const elAviso = buscar("#en-vigor-aviso");
  const elMas = buscar("#en-vigor-mas") as HTMLButtonElement;
  const elCsv = buscar("#en-vigor-csv") as HTMLButtonElement;
  const elImprimir = buscar("#en-vigor-imprimir") as HTMLButtonElement;
  cabecera(tabla, COLUMNAS_LISTA_MAESTRA);

  let filas: FilaEnVigor[] = [];
  let cursor: string | null = null;
  /** Las páginas leídas desde la primera. */
  let paginas = 0;
  let carga = 0;

  /** Una página más (o la primera): false si falló o si otra carga la sustituyó. */
  async function cargar(desdeCero: boolean): Promise<boolean> {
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
      if (esta === carga) mostrarError(elError, e);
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
    tbody?.replaceChildren(
      ...filasListaMaestra(filas).map((f) => {
        const tr = elemento("tr");
        tr.dataset["revision"] = f.revision_id;
        const celdas = celdasListaMaestra(f).map((c) => elemento("td", c));
        const desde = celdas[4];
        if (desde !== undefined) desde.replaceChildren(hora(f.desde));
        tr.append(...celdas);
        return tr;
      }),
    );
    elAviso.textContent = filas.length === 0 ? "No hay documentos en vigor en esta KB." : "";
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
      elError.textContent = `La lista tiene más de ${String(MAX_PAGINAS)} páginas: no se descarga ni se imprime incompleta.`;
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
      if (entera) hacer();
    });
  }

  elMas.addEventListener("click", () => {
    void cargar(false);
  });
  elCsv.addEventListener("click", () => {
    conLaListaEntera(() => {
      descargarCsv(csvListaMaestra(filasListaMaestra(filas)), nombreCsv("lista-maestra", op.kb));
    });
  });
  elImprimir.addEventListener("click", () => {
    conLaListaEntera(() => {
      document.body.classList.add(CLASE_IMPRIMIR_LISTA);
      addEventListener(
        "afterprint",
        () => {
          document.body.classList.remove(CLASE_IMPRIMIR_LISTA);
        },
        { once: true },
      );
      print();
    });
  });
  return {
    cargada: cargar(true).then(() => undefined),
  };
}

/** Monta la historia de una solicitud (la sección #seccion-historia de `raiz`): pide al enviarla. */
export function montarHistoria(raiz: HTMLElement, op: Omit<OpcionesRevision, "politica">): void {
  const pedir: Pedir = op.pedir ?? ((u, i) => fetch(u, i));
  const buscar = (sel: string): HTMLElement => buscarEn(raiz, sel);
  const seccion = buscar("#seccion-historia");
  const form = buscar("#historia-form") as HTMLFormElement;
  const entrada = buscar("#historia-solicitud") as HTMLInputElement;
  const tabla = buscar("#historia") as HTMLTableElement;
  const elError = buscar("#historia-error");
  const elAviso = buscar("#historia-aviso");
  const elCsv = buscar("#historia-csv") as HTMLButtonElement;
  cabecera(tabla, COLUMNAS_HISTORIA);

  let historia: { request_id: string; filas: FilaHistoria[] } | null = null;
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
      const h = historiaDeSolicitud(eventos, request_id);
      historia = { request_id, filas: h.filas };
      const avisos: string[] = [];
      if (h.filas.length === 0) avisos.push("No hay eventos de esa solicitud en la cadena.");
      if (h.omitidos > 0)
        avisos.push(
          `${String(h.omitidos)} líneas de la cadena no se pudieron leer: no se muestran.`,
        );
      if (cursor !== null)
        avisos.push(
          `Solo se leyeron las primeras ${String(MAX_PAGINAS)} páginas de la cadena: la historia puede estar incompleta.`,
        );
      elAviso.textContent = avisos.join(" ");
      tabla.tBodies[0]?.replaceChildren(
        ...h.filas.map((f) => {
          const tr = elemento("tr");
          tr.dataset["seq"] = String(f.seq);
          const celdas = celdasHistoria(f).map((c) => elemento("td", c));
          const cuando = celdas[0];
          if (cuando !== undefined) cuando.replaceChildren(hora(f.hora));
          tr.append(...celdas);
          return tr;
        }),
      );
      tabla.hidden = h.filas.length === 0;
      elCsv.hidden = h.filas.length === 0;
    } catch (e) {
      if (esta === carga) mostrarError(elError, e);
    } finally {
      if (esta === carga) seccion.dataset["listo"] = "1";
    }
  }

  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    const id = entrada.value.trim();
    if (id === "") {
      elError.textContent = "Escribe el identificador de la solicitud.";
      return;
    }
    void cargar(id);
  });
  elCsv.addEventListener("click", () => {
    if (historia === null) return;
    descargarCsv(csvHistoria(historia.filas), nombreCsv("historia", historia.request_id));
  });
}
