// SPDX-License-Identifier: GPL-3.0-or-later
// La cabecera del nodo encima del cuerpo (ADR-0016): hoy, el título. Liga un <input> con el
// controlador de la pestaña (pestana.ts): lo que se escribe sale como cambio del título, y lo que
// llega de otros se pinta sin mover el cursor de quien escribe (se lleva por encima del cambio).
// Mientras se compone un carácter (un método de entrada), el campo no se pinta: se pinta al terminar
// (lo que se va escribiendo sí sale, como cualquier cambio).
// Al terminar, lo compuesto se recoge primero: hay navegadores que dan el último «input» después de
// «compositionend» (Firefox con Playwright), y pintar antes lo borraría.
//
// Y, más abajo, la cabecera de la carcasa (#cabecera en app.html): el historial, la ruta («KB ›
// página»), la ficha del estado y las acciones de la KB, con sus textos del catálogo
// (textos-cabecera.ts). Lo que decide va en funciones puras (viewName, tabTitle, statusChip en
// estado-conexion.ts); lo de aquí abajo solo lo pone en el DOM.
import { crearIcono } from "../componentes/iconos.ts";
import { diferencia } from "./campos.ts";
import type { Motivo } from "./mensajes.ts";
import { CHIP_DELAY_MS, statusChip, textoDeConexion, type StatusChip } from "./estado-conexion.ts";
import { uiLanguage, type Language } from "./idioma.ts";
import type { NodoEnPestana } from "./pestana.ts";
import type { Ruta } from "./rutas.ts";
import { HEADER_TEXT, type HeaderText } from "./textos-cabecera.ts";

/** Lo que la cabecera usa de un <input> (las pruebas le dan uno de mentira). */
export interface CampoTexto {
  value: string;
  readOnly: boolean;
  selectionStart: number | null;
  selectionEnd: number | null;
  setSelectionRange(desde: number, hasta: number): void;
  addEventListener(
    tipo: "input" | "compositionstart" | "compositionend" | "blur",
    f: () => void,
  ): void;
  setAttribute(nombre: string, valor: string): void;
}

export interface Cabecera {
  /** Pinta lo que haya cambiado (el título, el modo). */
  pintar(): void;
}

/** `enfocado`: si el campo tiene el foco (para llevar el cursor por encima de lo que llega). */
export function montarCabecera(
  titulo: CampoTexto,
  nodo: NodoEnPestana,
  enfocado: () => boolean,
): Cabecera {
  // Lo que el campo enseña desde lo último que se pintó o se escribió: la base de lo que se escriba.
  let mostrado = nodo.titulo;
  let componiendo = false;
  titulo.value = mostrado;
  const pintar = () => {
    const soloLectura = nodo.modo.soloLectura || nodo.modo.parado !== undefined;
    titulo.readOnly = soloLectura;
    titulo.setAttribute("aria-readonly", String(soloLectura));
    if (componiendo) return;
    const t = nodo.titulo;
    if (t === titulo.value) {
      mostrado = t;
      return;
    }
    const cambio = diferencia(titulo.value, t);
    const desde = titulo.selectionStart;
    const hasta = titulo.selectionEnd;
    titulo.value = t;
    mostrado = t;
    if (enfocado() && desde !== null && hasta !== null) {
      titulo.setSelectionRange(cambio.mapPos(desde, 1), cambio.mapPos(hasta, 1));
    }
  };
  const recoger = () => {
    if (titulo.value === mostrado) return;
    nodo.editarTitulo(mostrado, titulo.value);
    mostrado = titulo.value;
  };
  titulo.addEventListener("input", () => {
    recoger();
    pintar();
  });
  titulo.addEventListener("compositionstart", () => {
    componiendo = true;
  });
  titulo.addEventListener("compositionend", () => {
    componiendo = false;
    recoger();
    pintar();
  });
  // Un navegador que no da «compositionend» (se pierde el foco a media composición) no deja el
  // campo sin pintar para siempre.
  titulo.addEventListener("blur", () => {
    if (!componiendo) return;
    componiendo = false;
    recoger();
    pintar();
  });
  nodo.alCambiarTitulo = pintar;
  pintar();
  return { pintar };
}

// ---------- La cabecera de la carcasa ----------

/** El nombre de una vista: el de un nodo es su título (o su id, hasta que llega el índice). */
export function viewName(
  r: Ruta,
  nodeTitle: (id: string) => string | undefined,
  idioma: Language = uiLanguage(),
): string {
  const t = HEADER_TEXT[idioma];
  switch (r.vista) {
    case "nodo":
      return nodeTitle(r.nodo) ?? r.nodo;
    case "revisiones":
      return t.reviewView;
    case "plantas":
      return t.floors;
    default:
      return t.index;
  }
}

/**
 * Lo que se sabe de los títulos (id → título), con un índice nuevo: los suyos, y el último conocido de
 * los que ya no están en él. La ruta y la pestaña de una página que se quitó mientras estaba abierta
 * siguen con su título, no con su id.
 */
export function rememberTitles(
  known: Map<string, string>,
  nodes: readonly { id: string; titulo: string }[],
): void {
  for (const n of nodes) known.set(n.id, n.titulo);
}

/** El título de la pestaña: la vista, la KB (por su título, o «la KB») y el sitio. */
export function tabTitle(
  view: string,
  kbTitle: string | undefined,
  idioma: Language = uiLanguage(),
): string {
  return `${view} · ${kbTitle ?? HEADER_TEXT[idioma].kbFallback} · mae-web`;
}

/**
 * Lo que enseña la ruta: «KB › página» si cabe entera; si no, solo la página (con puntos suspensivos si
 * ni ella cabe; entera en su title). La KB nunca se corta a medias junto a la página: está en la
 * columna de las páginas y en la pestaña. En el índice (sin página), la KB. Los anchos, en px: el
 * natural de cada parte y el hueco entre ellas.
 */
export function breadcrumbMode(m: {
  available: number;
  kb: number;
  sep: number;
  page: number;
  gap: number;
}): "full" | "page" {
  if (m.page <= 0) return "full";
  return m.kb + m.sep + m.page + 2 * m.gap <= m.available ? "full" : "page";
}

const elementoDe = (doc: Document, id: string): HTMLElement => {
  const e = doc.getElementById(id);
  if (e === null) throw new Error(`la cabecera no tiene #${id}`);
  return e;
};

/** Lo que el resto de la carcasa (app.ts) le pide a la cabecera. */
export interface ShellHeader {
  readonly text: HeaderText;
  /** La ruta: la página actual (nada en el índice), con el nombre entero en su title. */
  paintRoute(r: Ruta, name: string): void;
  /** «Ver»: lo mismo en el lector (la única acción principal), o nada si no hay lector. */
  setView(href: string | null): void;
  /**
   * «Novedades» (novedades.ts): un enlace a esa página, con su título, tras «Ver» y antes de las demás
   * acciones; o ninguno.
   */
  setNews(link: { href: string; title: string } | null): void;
  /** El estado de la conexión y de lo escrito: #estado (la frase entera) y la ficha. */
  paintStatus(
    estado: string,
    detalle: string | undefined,
    pendiente: boolean,
    motivo?: Motivo,
  ): void;
}

/**
 * Monta la cabecera de la carcasa: pone sus textos (del catálogo, en el idioma de la interfaz), los
 * iconos de «Back» y «Forward» en sus ranuras, y liga el historial. `doc`: el documento de la carcasa.
 */
export function mountShellHeader(doc: Document = document): ShellHeader {
  const t = HEADER_TEXT[uiLanguage()];
  const historial = elementoDe(doc, "historial");
  historial.setAttribute("aria-label", t.history);
  const pildora = (id: string, texto: string, icono: string, ranura: "start" | "end") => {
    const b = elementoDe(doc, id);
    const i = crearIcono(icono, doc);
    i.setAttribute("slot", ranura);
    b.replaceChildren(i, doc.createTextNode(texto));
    return b;
  };
  pildora("atras", t.back, "atras", "start").addEventListener("click", () => {
    history.back();
  });
  pildora("adelante", t.forward, "adelante", "end").addEventListener("click", () => {
    history.forward();
  });
  elementoDe(doc, "ruta").setAttribute("aria-label", t.breadcrumb);
  const acciones = elementoDe(doc, "enlaces-kb");
  acciones.setAttribute("aria-label", t.actions);
  elementoDe(doc, "a-revision").textContent = t.review;
  elementoDe(doc, "a-plantas").textContent = t.floors;
  elementoDe(doc, "a-clave").textContent = t.yourKey;

  const ruta = elementoDe(doc, "ruta");
  const rutaKb = elementoDe(doc, "ruta-kb");
  const actual = elementoDe(doc, "ruta-actual");
  const sep = elementoDe(doc, "ruta-sep");
  // Si la ruta cabe entera (breadcrumbMode), al cambiar su ancho o lo que dice; una vez por fotograma.
  // El ancho de la ruta no depende de lo de dentro (contain: inline-size, estilos-cabecera.css): poner
  // el modo no la vuelve a cambiar.
  let fotograma: number | undefined;
  const ajustar = () => {
    if (fotograma !== undefined) return;
    fotograma = requestAnimationFrame(() => {
      fotograma = undefined;
      const modo = breadcrumbMode({
        available: ruta.clientWidth,
        kb: rutaKb.scrollWidth,
        sep: sep.hidden ? 0 : sep.getBoundingClientRect().width,
        page: actual.scrollWidth,
        gap: parseFloat(getComputedStyle(ruta).columnGap) || 0,
      });
      if (ruta.dataset["modo"] !== modo) ruta.dataset["modo"] = modo;
    });
  };
  new ResizeObserver(ajustar).observe(ruta);
  const estado = elementoDe(doc, "estado");
  const ficha = elementoDe(doc, "chip-estado");
  const fichaTexto = doc.createElement("span");
  fichaTexto.className = "chip-texto";
  const punto = doc.createElement("span");
  punto.className = "chip-punto";
  ficha.replaceChildren(punto, fichaTexto);
  let espera: ReturnType<typeof setTimeout> | undefined;
  /** La última ficha pedida (la que pone la espera, si llega a ponerla), con la frase entera. */
  let pendienteDePoner: { f: StatusChip; frase: string } | undefined;
  const poner = () => {
    if (pendienteDePoner === undefined) return;
    const { f, frase } = pendienteDePoner;
    ficha.dataset["tono"] = f.tone;
    fichaTexto.textContent = f.label;
    ficha.title = frase;
    ficha.hidden = false;
  };

  return {
    text: t,
    paintRoute(r, name) {
      const indice = r.vista === "indice";
      actual.textContent = indice ? "" : name;
      if (indice) actual.removeAttribute("title");
      else actual.title = name;
      sep.hidden = indice;
      // El nombre de la KB también cambia antes de pintar la ruta (app.ts, ponerNombreKb).
      ajustar();
    },
    setView(href) {
      doc.getElementById("a-ver")?.remove();
      if (href === null) return;
      const a = doc.createElement("a");
      a.id = "a-ver";
      a.className = "accion-principal";
      a.href = href;
      a.textContent = t.view;
      a.title = t.viewTitle;
      acciones.prepend(a);
    },
    setNews(link) {
      const viejo = doc.getElementById("a-novedades");
      if (link === null) {
        viejo?.remove();
        return;
      }
      const a = viejo instanceof HTMLAnchorElement ? viejo : doc.createElement("a");
      a.id = "a-novedades";
      a.href = link.href;
      a.textContent = link.title;
      a.title = t.newsTitle;
      // Tras «Ver» (que se pone delante cuando lo hay), delante de las demás.
      if (!viejo) acciones.insertBefore(a, doc.getElementById("a-revision"));
    },
    paintStatus(e, detalle, pendiente, motivo) {
      estado.dataset["estado"] = e;
      estado.dataset["pendiente"] = String(pendiente);
      const frase = textoDeConexion(e, detalle, pendiente, undefined, motivo);
      estado.textContent = frase;
      // Entero en su title (y en el de la ficha): en la cabecera, la ficha dice unas palabras.
      estado.title = frase;
      const f = statusChip(e, detalle, pendiente, undefined, motivo);
      pendienteDePoner = { f, frase };
      if (!f.show) {
        clearTimeout(espera);
        espera = undefined;
        ficha.hidden = true;
        return;
      }
      // «Guardando», con la ficha aún callada: sale si sigue así al cabo de CHIP_DELAY_MS. Un estado
      // igual que llega mientras tanto no vuelve a empezar la cuenta (si no, escribiendo sin parar, no
      // saldría nunca).
      if (f.delayed && ficha.hidden) {
        espera ??= setTimeout(() => {
          espera = undefined;
          poner();
        }, CHIP_DELAY_MS);
        return;
      }
      clearTimeout(espera);
      espera = undefined;
      poner();
    },
  };
}
