// SPDX-License-Identifier: GPL-3.0-or-later
// Lo que ve quien solo lee una KB con revisión de documentos (MAE ADR-113 enmienda 5; ADR-0023:
// quien lee, la versión en vigor): el índice de los documentos en vigor y cada
// documento con su banda (código, título, revisión, estado, en vigor desde) sobre su texto en vigor,
// compuesto como el resto de las páginas (mae-org, en el marco aislado de vista-previa.ts). Una
// revisión anterior, solo pidiéndola por su id (?revision=), con su estado en la banda y el camino a la
// en vigor. Sin revisión en vigor, se dice; cortado, no se enseña.
//
// Nada de lo que contesta el demonio se lee como marcado aquí: textContent; el cuerpo va solo por
// mae-org (el saneador) al marco con su CSP y sin scripts.
import type { Composicion, Destino, EntradaComposicion } from "../mae-org/componer.ts";
import { uiLanguage, type Language } from "./idioma.ts";
import {
  CuerpoCortado,
  llamarListaPublicada,
  llamarPaginaPublicada,
  ordenPublicado,
  type FilaPublicada,
  type PaginaPublicada,
} from "./publicada.ts";
import { ErrorRevision, type Pedir } from "./revisiones.ts";
import { PUBLISHED_TEXT, type PublishedText } from "./textos-publicada.ts";
import { pintorDeMarco } from "./vista-previa.ts";
import { esRetirada, paginaRetirada } from "./retirada.ts";
import { enlaceApartado } from "./ancla.ts";
import { copiarEnlaceApartado } from "./copiar-apartado.ts";
import { PAGE_TEXT } from "./textos-pagina.ts";
import { adjuntosDe } from "../mae-org/adjuntos.ts";
import { composeWithForeign, foreignLinksFrom } from "./cross-kb-links.ts";
import { buildMetaLine } from "./meta-line.ts";
import { HOME_ID } from "./explorador.ts";
import { LEFT_TEXT } from "./textos-izquierda.ts";
import { allPagesLink, rowsWithTag } from "./vista-indice.ts";

export interface OpcionesPublicada {
  kb: string;
  /** La dirección de la página de un nodo (y de una revisión suya, con ?revision=). */
  hrefDe: (nodo: string, revision?: string) => string;
  pedir?: Pedir;
  language?: Language;
  /** Cuando la vista quedó pintada (o con su error): las pruebas y los flujos esperan a esto. */
  alListo?: () => void;
  /**
   * MAE niega la KB porque su operador la retiró (kb_withdrawn, retirada.ts): la vista ya enseña la
   * página fija; la app lo apunta para todas las vistas.
   */
  alRetirada?: () => void;
  /**
   * La página que se enseña, cuando es otra que la pedida: se pidió el id de un apartado suyo (ver
   * ancla.ts). La app marca esa página en el explorador.
   */
  alPagina?: (node_id: string) => void;
  /** El cuerpo de la página que se compone, y cómo ir a su apartado n-ésimo (columna-lector.ts). */
  alTexto?: (cuerpo: string, irAlApartado: (n: number) => void) => void;
  /** La portada de la KB (home_node de kb/query.capabilities); sin ella, HOME_ID. */
  portada?: string;
}

const textos = (op: { language?: Language }): PublishedText =>
  PUBLISHED_TEXT[op.language ?? uiLanguage()];

function elemento<K extends keyof HTMLElementTagNameMap>(
  etiqueta: K,
  texto?: string,
): HTMLElementTagNameMap[K] {
  const e = document.createElement(etiqueta);
  if (texto !== undefined) e.textContent = texto;
  return e;
}

/** Una fecha del demonio (RFC 3339), como fecha del idioma, con la exacta en datetime y title. */
function fecha(marca: string, t: PublishedText): HTMLTimeElement {
  const el = elemento("time");
  el.dateTime = marca;
  el.title = marca;
  const d = new Date(marca);
  el.textContent = Number.isNaN(d.getTime()) ? marca : d.toLocaleDateString(t.locale);
  return el;
}
const fechaTexto = (marca: string | null, t: PublishedText): string | null => {
  if (marca === null) return null;
  const d = new Date(marca);
  return Number.isNaN(d.getTime()) ? marca : d.toLocaleDateString(t.locale);
};

/** Un error que no es de los que se explican: su texto y su kind (o dónde falló). */
function textoDeFallo(e: unknown): string {
  if (e instanceof ErrorRevision) return e.kind;
  return e instanceof Error ? e.name : "error";
}

/**
 * La lista publicada de una KB, una vez por pestaña: el índice, el mapa de enlaces y el explorador
 * (app.ts) la comparten.
 */
const listas = new Map<string, Promise<{ nodes: FilaPublicada[]; entera: boolean }>>();
export function listaDe(
  kb: string,
  pedir: Pedir | undefined,
): Promise<{ nodes: FilaPublicada[]; entera: boolean }> {
  let l = listas.get(kb);
  if (l === undefined) {
    l = llamarListaPublicada(kb, pedir);
    listas.set(kb, l);
    // Si falla, se vuelve a pedir la próxima vez.
    l.catch(() => listas.delete(kb));
  }
  return l;
}
/** Para las pruebas: olvidar las listas leídas. */
export function olvidarListas(): void {
  listas.clear();
}

export interface OpcionesIndicePublicado extends OpcionesPublicada {
  /** La etiqueta de la dirección (?etiqueta=…): solo sus documentos, como en el índice de trabajo. */
  tag?: string;
  /** El índice entero (sin la etiqueta). */
  allHref?: string;
}

/** El índice de los documentos en vigor. Devuelve cómo desmontarlo. */
export function montarIndicePublicado(el: HTMLElement, op: OpcionesIndicePublicado): () => void {
  const t = textos(op);
  const left = LEFT_TEXT[op.language ?? uiLanguage()];
  const { tag } = op;
  let vivo = true;
  const seccion = elemento("section");
  seccion.id = "publicada-indice";
  seccion.className = "publicada";
  const h = elemento("h1", tag === undefined ? t.index.heading : left.tagTitle(tag));
  const nota = elemento("p", t.index.note);
  nota.className = "nota";
  const lista = elemento("ul");
  lista.className = "publicada-lista";
  const aviso = elemento("p");
  aviso.id = "publicada-aviso";
  const error = elemento("p");
  error.id = "publicada-error";
  error.setAttribute("role", "alert");
  seccion.append(h, nota, aviso, lista, error);
  if (tag !== undefined && op.allHref !== undefined) nota.after(allPagesLink(op.allHref, left));
  el.replaceChildren(seccion);
  // El índice, siempre la lista de ahora: lo derogado o sustituido mientras la pestaña seguía abierta
  // no sale como en vigor. (Las páginas comparten esta lectura para su mapa de enlaces.)
  listas.delete(op.kb);
  void listaDe(op.kb, op.pedir).then(
    ({ nodes, entera }) => {
      if (!vivo) return;
      const these = rowsWithTag(nodes, tag);
      lista.replaceChildren(
        ...[...these].sort(ordenPublicado).map((n) => {
          const li = elemento("li");
          const a = elemento("a");
          a.href = op.hrefDe(n.node_id);
          const codigo = elemento("span", n.revision.doc_code ?? t.index.noCode);
          codigo.className = "codigo";
          a.append(codigo, " ", n.title);
          const datos = elemento(
            "span",
            t.index.row(String(n.revision.rev ?? "—"), fechaTexto(n.revision.in_force_at, t)),
          );
          datos.className = "datos";
          li.append(a, " ", datos);
          return li;
        }),
      );
      // Con la lista cortada no se dice que ninguna tiene la etiqueta: puede estar en lo que falta.
      aviso.textContent =
        nodes.length === 0
          ? t.index.none
          : !entera
            ? t.index.incomplete
            : these.length === 0
              ? left.noTagged
              : "";
      seccion.dataset["listo"] = "1";
      op.alListo?.();
    },
    (e: unknown) => {
      if (!vivo) return;
      if (esRetirada(e)) {
        seccion.replaceChildren(paginaRetirada(document, op.language ?? uiLanguage()));
        op.alRetirada?.();
      } else error.textContent = textoDeFallo(e);
      seccion.dataset["listo"] = "1";
      op.alListo?.();
    },
  );
  return () => {
    vivo = false;
  };
}

export interface OpcionesPaginaPublicada extends OpcionesPublicada {
  nodo: string;
  /** Una revisión pedida por su id (?revision=); sin ella, la en vigor. */
  revision?: string;
  /**
   * La abre quien edita (la revisión que va a revisar o aprobar): la banda dice qué revisión es, y el
   * camino de vuelta es a la copia de trabajo (hrefDe sin revisión), no a la en vigor.
   */
  desdeElEditor?: boolean;
  /** El compositor de mae-org (en su Worker): el mismo de las demás páginas. */
  componer: (entrada: EntradaComposicion) => Promise<Composicion>;
  /**
   * Las KB que quien lee tiene en su lista, para los enlaces a otras KB (cross-kb-links.ts). Sin
   * esto, un enlace a otra KB sale sin resolver, como antes.
   */
  readableKbs?: () => ReadonlySet<string> | undefined;
}

/** La página de un documento en la vista publicada. Devuelve cómo desmontarla. */
export function montarPaginaPublicada(el: HTMLElement, op: OpcionesPaginaPublicada): () => void {
  const t = textos(op);
  let vivo = true;
  let soltarPintor: () => void = () => undefined;
  const art = elemento("article");
  art.id = "publicada";
  art.className = "publicada";
  const estado = elemento("p", t.page.reading);
  estado.id = "publicada-estado";
  estado.setAttribute("role", "status");
  art.append(estado);
  el.replaceChildren(art);
  const listo = () => {
    art.dataset["listo"] = "1";
    op.alListo?.();
  };

  const revision = op.revision ?? null;
  void llamarPaginaPublicada(op.kb, op.nodo, revision, op.pedir).then(
    (p) => {
      if (!vivo) return;
      pintarPagina(p);
    },
    (e: unknown) => {
      if (!vivo) return;
      pintarFallo(e);
      listo();
    },
  );

  function pintarPagina(p: PaginaPublicada): void {
    const banda = elemento("header");
    banda.className = "banda-publicada";
    banda.dataset["estado"] = p.revision.state;
    const h = elemento("h1", p.title);
    const datos = elemento("dl");
    const fila = (dt: string, dd: string | HTMLElement) => {
      const d = elemento("dd");
      d.append(dd);
      datos.append(elemento("dt", dt), d);
    };
    fila(t.page.code, p.revision.doc_code ?? t.index.noCode);
    fila(t.page.revision, String(p.revision.rev ?? "—"));
    fila(t.page.state, t.page.states[p.revision.state]);
    if (p.revision.state === "in_force" && p.revision.in_force_at !== null)
      fila(t.page.inForceSince, fecha(p.revision.in_force_at, t));
    banda.append(h, datos);
    // La línea bajo el título, tras los datos: lo que pide la portada (la lista publicada trae sus
    // propiedades), al llegar.
    void pintarMeta(datos, p);
    const congelada = op.desdeElEditor === true && revision !== null;
    if (congelada || p.revision.state !== "in_force") {
      const no = elemento("p", congelada ? t.page.frozen(revision) : t.page.notInForce);
      no.className = "aviso-no-vigente";
      const a = elemento("a", congelada ? t.page.toWorkingCopy : t.page.toInForce);
      a.href = op.hrefDe(op.nodo);
      no.append(" ", a);
      banda.append(no);
    }
    const contenedor = elemento("div");
    contenedor.id = "vista-previa";
    const elEstadoMarco = elemento("p");
    elEstadoMarco.id = "vista-previa-estado";
    art.replaceChildren(banda, contenedor, elEstadoMarco, estado);
    estado.textContent = "";
    const pintor = pintorDeMarco(contenedor, elEstadoMarco, undefined, op.kb);
    soltarPintor = () => {
      pintor.destroy();
    };
    art.dataset["pagina"] = p.node_id;
    // «Copiar enlace» en cada apartado con :ID:: la ruta del lector.
    pintor.copiarApartados((a, b) => {
      copiarEnlaceApartado(
        enlaceApartado(location.origin, op.kb, a),
        b,
        PAGE_TEXT[op.language ?? uiLanguage()],
      );
    });
    if (p.anchor !== null) {
      pintor.irAlAncla(p.anchor);
      op.alPagina?.(p.node_id);
    }
    // Sus imágenes: los adjuntos de la versión que se enseña (los de la publicada, no los de hoy).
    const adjuntos = adjuntosDe(op.kb, p.attachments);
    pintor.leer(true);
    op.alTexto?.(p.body, (n) => {
      pintor.irAlApartado(n);
    });
    // Los de otras KB, por lo que dijo MAE con la página; los de esta, solo su mapa (lo en vigor).
    const foreignLinks = foreignLinksFrom(p.targets, op.readableKbs, op.kb);
    void enlacesDe()
      .then((enlaces) =>
        composeWithForeign(
          op.componer,
          { texto: p.body, enlaces, ...(adjuntos === null ? {} : { adjuntos }) },
          op.kb,
          foreignLinks,
        ),
      )
      .then(
        (c) => {
          if (!vivo) return;
          pintor.pintar(c.html);
          listo();
        },
        (e: unknown) => {
          if (!vivo) return;
          pintor.estado({ estado: "error", mensaje: e instanceof Error ? e.message : "mae-org" });
          listo();
        },
      );
  }

  /** La línea bajo el título; si la lista falla o la portada no está en ella, ninguna y sin error. */
  async function pintarMeta(tras: HTMLElement, p: PaginaPublicada): Promise<void> {
    try {
      const { nodes } = await listaDe(op.kb, op.pedir);
      if (!vivo) return;
      const portadaId = op.portada ?? HOME_ID;
      const portada = nodes.find((n) => n.node_id === portadaId)?.properties;
      if (portada === undefined) return;
      const linea = buildMetaLine(document, p.properties, portada, op.hrefDe);
      if (linea !== null) tras.after(linea);
    } catch {
      // Sin lista, sin línea.
    }
  }

  /** El mapa de enlaces: los documentos publicados (un enlace a otro sin publicar no lleva a nada). */
  async function enlacesDe(): Promise<Record<string, Destino>> {
    try {
      const { nodes } = await listaDe(op.kb, op.pedir);
      return Object.fromEntries(
        nodes.map((n) => [n.node_id, { href: op.hrefDe(n.node_id), title: n.title }]),
      );
    } catch {
      return {};
    }
  }

  function pintarFallo(e: unknown): void {
    if (esRetirada(e)) {
      estado.textContent = "";
      art.replaceChildren(paginaRetirada(document, op.language ?? uiLanguage()), estado);
      op.alRetirada?.();
      return;
    }
    const sec = elemento("section");
    sec.className = "publicada-sin";
    if (e instanceof ErrorRevision && e.kind === "node_not_in_kb" && revision === null) {
      sec.id = "publicada-sin-vigor";
      sec.append(elemento("h1", t.page.noneHeading), elemento("p", t.page.noneText));
    } else if (e instanceof ErrorRevision && e.kind === "unknown_revision") {
      sec.id = "publicada-revision-no";
      const p = elemento("p", t.page.revisionUnavailable);
      const a = elemento("a", op.desdeElEditor === true ? t.page.toWorkingCopy : t.page.toInForce);
      a.href = op.hrefDe(op.nodo);
      p.append(" ", a);
      sec.append(p);
    } else if (e instanceof CuerpoCortado) {
      sec.id = "publicada-grande";
      sec.append(elemento("p", t.page.tooLarge));
    } else {
      sec.id = "publicada-error";
      const p = elemento("p");
      p.setAttribute("role", "alert");
      const c = elemento("code", textoDeFallo(e));
      p.append(c);
      sec.append(p);
    }
    estado.textContent = "";
    art.replaceChildren(sec, estado);
  }

  return () => {
    vivo = false;
    soltarPintor();
  };
}
