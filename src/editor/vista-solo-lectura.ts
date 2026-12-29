// SPDX-License-Identifier: GPL-3.0-or-later
// Lo que ve quien abre una KB de solo lectura (solo-lectura.ts; la réplica de un repositorio de
// publicación): el índice de sus páginas y cada página con su título y su «Actualizado» (la
// fecha en que cambió su contenido: en la réplica, la del commit) sobre su texto, compuesto como el
// resto de las páginas (mae-org, en el marco aislado de vista-previa.ts). Es lo mismo para todos: en
// una KB de solo lectura nadie edita, así que no hay editor que abrir.
//
// Nada de lo que contesta el demonio se lee como marcado aquí: textContent; el cuerpo va solo por
// mae-org (el saneador) al marco con su CSP y sin scripts.
import type { Composicion, Destino, EntradaComposicion } from "../mae-org/componer.ts";
import { adjuntosDe } from "../mae-org/adjuntos.ts";
import { uiLanguage, type Language } from "./idioma.ts";
import { CuerpoCortado } from "./publicada.ts";
import { ErrorRevision, type Pedir } from "./revisiones.ts";
import {
  llamarListaTrabajo,
  llamarPaginaTrabajo,
  ordenTrabajo,
  type Actualizado,
  type FilaTrabajo,
  type PaginaTrabajo,
} from "./solo-lectura.ts";
import { READ_ONLY_TEXT, type ReadOnlyText } from "./textos-solo-lectura.ts";
import { pintorDeMarco } from "./vista-previa.ts";
import { esRetirada, paginaRetirada } from "./retirada.ts";
import { enlaceApartado } from "./ancla.ts";
import { copiarEnlaceApartado } from "./copiar-apartado.ts";
import { PAGE_TEXT } from "./textos-pagina.ts";
import { buildMetaLine } from "./meta-line.ts";
import { HOME_ID } from "./explorador.ts";
import { LEFT_TEXT } from "./textos-izquierda.ts";
import { allPagesLink, rowsWithTag } from "./vista-indice.ts";
import { RESTRICTED, composeWithForeign, foreignLinksFrom } from "./cross-kb-links.ts";

export interface OpcionesSoloLectura {
  kb: string;
  /** La dirección de la página de un nodo. */
  hrefDe: (nodo: string) => string;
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
  /**
   * Las KB de quien lee (kb/query.my_kbs; undefined mientras no se sepan), para los enlaces a otras KB
   * (cross-kb-links.ts): dónde está cada destino lo dice MAE con la página (targets). Sin esto, un
   * enlace a otra KB sale sin resolver, como uno a una página que no existe.
   */
  readableKbs?: () => ReadonlySet<string> | undefined;
}

const textos = (op: { language?: Language }): ReadOnlyText =>
  READ_ONLY_TEXT[op.language ?? uiLanguage()];

function elemento<K extends keyof HTMLElementTagNameMap>(
  etiqueta: K,
  texto?: string,
): HTMLElementTagNameMap[K] {
  const e = document.createElement(etiqueta);
  if (texto !== undefined) e.textContent = texto;
  return e;
}

/**
 * «Actualizado» (actualizadoDe): un día de la página, el mismo en toda zona horaria; o un instante del
 * demonio (RFC 3339, ya comprobado), como fecha del idioma, con el exacto en title.
 */
function fecha(a: Actualizado, t: ReadOnlyText): HTMLTimeElement {
  const el = elemento("time");
  if ("dia" in a) {
    el.dateTime = a.dia;
    el.textContent = new Date(`${a.dia}T00:00:00Z`).toLocaleDateString(t.locale, {
      timeZone: "UTC",
    });
  } else {
    el.dateTime = a.instante;
    el.title = a.instante;
    el.textContent = new Date(a.instante).toLocaleDateString(t.locale);
  }
  return el;
}

/** Un error que no es de los que se explican: su kind (o dónde falló). */
function textoDeFallo(e: unknown): string {
  if (e instanceof ErrorRevision) return e.kind;
  return e instanceof Error ? e.name : "error";
}

/**
 * La lista de trabajo de una KB, una vez por pestaña: el índice, el mapa de enlaces y el explorador
 * (app.ts) la comparten. El índice la vuelve a leer al abrirse.
 */
const listas = new Map<string, Promise<{ nodes: FilaTrabajo[]; entera: boolean }>>();
export function listaTrabajoDe(
  kb: string,
  pedir: Pedir | undefined,
): Promise<{ nodes: FilaTrabajo[]; entera: boolean }> {
  let l = listas.get(kb);
  if (l === undefined) {
    l = llamarListaTrabajo(kb, pedir);
    listas.set(kb, l);
    // Si falla, se vuelve a pedir la próxima vez.
    l.catch(() => listas.delete(kb));
  }
  return l;
}
/** Para las pruebas: olvidar las listas leídas. */
export function olvidarListasTrabajo(): void {
  listas.clear();
}

export interface OpcionesIndiceSoloLectura extends OpcionesSoloLectura {
  /** La etiqueta de la dirección (?etiqueta=…): solo sus páginas, como en el índice de trabajo. */
  tag?: string;
  /** El índice entero (sin la etiqueta). */
  allHref?: string;
}

/** El índice de las páginas. Devuelve cómo desmontarlo. */
export function montarIndiceSoloLectura(
  el: HTMLElement,
  op: OpcionesIndiceSoloLectura,
): () => void {
  const t = textos(op);
  const left = LEFT_TEXT[op.language ?? uiLanguage()];
  const { tag } = op;
  let vivo = true;
  const seccion = elemento("section");
  seccion.id = "solo-lectura-indice";
  seccion.className = "publicada";
  const lista = elemento("ul");
  lista.className = "publicada-lista";
  const aviso = elemento("p");
  aviso.id = "solo-lectura-aviso";
  const error = elemento("p");
  error.id = "solo-lectura-error";
  error.setAttribute("role", "alert");
  const h = elemento("h1", tag === undefined ? t.index.heading : left.tagTitle(tag));
  seccion.append(h, aviso, lista, error);
  if (tag !== undefined && op.allHref !== undefined) h.after(allPagesLink(op.allHref, left));
  el.replaceChildren(seccion);
  const listo = () => {
    seccion.dataset["listo"] = "1";
    op.alListo?.();
  };
  // El índice, siempre la lista de ahora (la réplica cambia con cada siembra).
  listas.delete(op.kb);
  void listaTrabajoDe(op.kb, op.pedir).then(
    ({ nodes, entera }) => {
      if (!vivo) return;
      const these = rowsWithTag(nodes, tag);
      lista.replaceChildren(
        ...[...these].sort(ordenTrabajo).map((n) => {
          const li = elemento("li");
          const a = elemento("a", n.title === "" ? n.node_id : n.title);
          a.href = op.hrefDe(n.node_id);
          li.append(a);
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
      listo();
    },
    (e: unknown) => {
      if (!vivo) return;
      if (esRetirada(e)) {
        seccion.replaceChildren(paginaRetirada(document, op.language ?? uiLanguage()));
        op.alRetirada?.();
      } else error.textContent = textoDeFallo(e);
      listo();
    },
  );
  return () => {
    vivo = false;
  };
}

export interface OpcionesPaginaSoloLectura extends OpcionesSoloLectura {
  nodo: string;
  /** El compositor de mae-org (en su Worker): el mismo de las demás páginas. */
  componer: (entrada: EntradaComposicion) => Promise<Composicion>;
}

/** La página de un nodo. Devuelve cómo desmontarla. */
export function montarPaginaSoloLectura(
  el: HTMLElement,
  op: OpcionesPaginaSoloLectura,
): () => void {
  const t = textos(op);
  let vivo = true;
  let soltarPintor: () => void = () => undefined;
  const art = elemento("article");
  art.id = "solo-lectura";
  art.className = "publicada";
  const estado = elemento("p", t.page.reading);
  estado.id = "solo-lectura-estado";
  estado.setAttribute("role", "status");
  art.append(estado);
  el.replaceChildren(art);
  const listo = () => {
    art.dataset["listo"] = "1";
    op.alListo?.();
  };

  void llamarPaginaTrabajo(op.kb, op.nodo, op.pedir).then(
    (p) => {
      if (vivo) pintarPagina(p);
    },
    (e: unknown) => {
      if (!vivo) return;
      pintarFallo(e);
      listo();
    },
  );

  function pintarPagina(p: PaginaTrabajo): void {
    const cabecera = elemento("header");
    cabecera.className = "banda-solo-lectura";
    cabecera.append(elemento("h1", p.title === "" ? p.node_id : p.title));
    if (p.actualizado !== null) {
      const datos = elemento("p");
      datos.className = "actualizado";
      datos.append(`${t.page.updated} `, fecha(p.actualizado, t));
      cabecera.append(datos);
    }
    // La línea bajo el título: lo que pide la portada (la lista trae sus propiedades), al llegar.
    // data-meta, cuando ya se sabe (con línea o sin ella): lo mira el rastreo de lo servido.
    void listaTrabajoDe(op.kb, op.pedir).then(
      ({ nodes }) => {
        if (!vivo) return;
        pintarMeta(cabecera, p, nodes);
        cabecera.dataset["meta"] = "1";
      },
      () => {
        // Sin la línea (la lista falló): no «1», para que el rastreo no la dé por vista.
        cabecera.dataset["meta"] = "error";
      },
    );
    const contenedor = elemento("div");
    contenedor.id = "vista-previa";
    const elEstadoMarco = elemento("p");
    elEstadoMarco.id = "vista-previa-estado";
    art.replaceChildren(cabecera, contenedor, elEstadoMarco, estado);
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
    const adjuntos = adjuntosDe(op.kb, p.attachments);
    pintor.leer(true);
    op.alTexto?.(p.body, (n) => {
      pintor.irAlApartado(n);
    });
    const foreignLinks = foreignLinksFrom(p.targets, op.readableKbs);
    const base = {
      texto: p.body,
      unresolvedText: RESTRICTED[op.language ?? uiLanguage()],
      ...(adjuntos === null ? {} : { adjuntos }),
    };
    void enlacesDe()
      .then((enlaces) => composeWithForeign(op.componer, { ...base, enlaces }, op.kb, foreignLinks))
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

  /** La línea bajo el título (valor-enlace.ts): las propiedades que pide la portada, con su valor. */
  function pintarMeta(
    cabecera: HTMLElement,
    p: PaginaTrabajo,
    nodes: readonly FilaTrabajo[],
  ): void {
    const portadaId = op.portada ?? HOME_ID;
    const portada = nodes.find((n) => n.node_id === portadaId)?.properties;
    const linea = buildMetaLine(document, p.properties, portada, op.hrefDe);
    if (linea !== null) cabecera.append(linea);
  }

  /** El mapa de enlaces: las páginas de la KB (un enlace a otra cosa no lleva a nada). */
  async function enlacesDe(): Promise<Record<string, Destino>> {
    try {
      const { nodes } = await listaTrabajoDe(op.kb, op.pedir);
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
    if (e instanceof ErrorRevision && e.kind === "node_not_in_kb") {
      sec.id = "solo-lectura-no-esta";
      sec.append(elemento("h1", t.page.notFoundHeading), elemento("p", t.page.notFoundText));
    } else if (e instanceof CuerpoCortado) {
      sec.id = "solo-lectura-grande";
      sec.append(elemento("p", t.page.tooLarge));
    } else {
      sec.id = "solo-lectura-error";
      const p = elemento("p");
      p.setAttribute("role", "alert");
      p.append(elemento("code", textoDeFallo(e)));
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
