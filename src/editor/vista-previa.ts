// SPDX-License-Identifier: GPL-3.0-or-later
// La vista previa del nodo en el editor: la página tal como la compondrá el lector, del mismo
// compositor (mae-org, `renderHtml`, en su Worker) y con las mismas entradas: el texto y el mapa
// de enlaces de la KB (src/mae-org/enlaces.ts).
//
// Se compone cuando el texto (o el mapa) lleva `espera` ms sin cambiar, una composición a la vez; lo
// que cambie mientras se compone vuelve a componerse al acabar. Mientras lo que se ve no es lo último,
// lo dice ("actualizando"), y si mae-org no puede componer, también, con lo último que se compuso
// a la vista (nunca en blanco). No compone hasta tener el texto y el mapa de enlaces.
//
// El HTML va a un iframe aislado: sin scripts, formularios ni ventanas (sandbox) y sin pedir nada
// fuera (CSP). mae-org es el saneador (docs/arquitectura.org, frontera XSS); esto es una segunda
// barrera, porque la página del editor tiene la sesión con el demonio. Los clics en enlaces los lleva
// la página: las notas y los encabezados, dentro del marco; lo demás, a otra pestaña sin opener.
//
// La lógica está en ControlVistaPrevia, sin DOM (la prueban las pruebas de Node).
import { htmlDeVistaPrevia } from "./confianza.ts";
import { irA as irAPagina } from "./ir.ts";
import { conConsulta, consultaDe } from "./parametros.ts";
import { leerRuta } from "./rutas.ts";
import { ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { uiLanguage } from "./idioma.ts";
import { afterCollapseAll, collapseAllAction, countWords } from "./modo-pagina.ts";
import { PAGE_TEXT } from "./textos-pagina.ts";
import { anclaDeSeccion, seccionDeAncla } from "./ancla.ts";
import type { Adjuntos } from "../mae-org/adjuntos.ts";
import type { Composicion, Destino, EntradaComposicion } from "../mae-org/componer.ts";
import { esKbId } from "../comun/ids.ts";

export type Componedor = (entrada: EntradaComposicion) => Promise<Composicion>;

export type EstadoVistaPrevia =
  | { estado: "al-dia"; diagnosticos: readonly string[] }
  | { estado: "actualizando" }
  | { estado: "error"; mensaje: string };

export interface PintorVistaPrevia {
  /** El HTML de una composición nueva. */
  pintar(html: string): void;
  /** Si lo que se ve es lo último, si se está poniendo al día, o si mae-org no pudo componer. */
  estado(e: EstadoVistaPrevia): void;
}

/** Los temporizadores (las pruebas dan unos de mentira). */
export interface Temporizador {
  poner(f: () => void, ms: number): unknown;
  quitar(t: unknown): void;
}

const RELOJ: Temporizador = {
  poner: (f, ms) => setTimeout(f, ms),
  quitar: (t) => {
    clearTimeout(t as ReturnType<typeof setTimeout>);
  },
};

/** Lo que se espera tras la última tecla antes de componer (el objetivo: ≤ 1 s en total). */
export const ESPERA_VISTA_PREVIA = 200;

export class ControlVistaPrevia {
  private readonly componer: Componedor;
  private readonly leerTexto: () => string;
  private readonly pintor: PintorVistaPrevia;
  private readonly espera: number;
  private readonly reloj: Temporizador;
  private enlaces: Record<string, Destino> = {};
  /** Las páginas de la KB en su papelera (identificador → el título que tenían): llegan aparte del
   * índice, y sin ellas se compone igual (un enlace a una sale sin resolver). */
  private borradas: Record<string, string> = {};
  // Los adjuntos del nodo, cuando llegan (kb/query.get). Sin ellos se compone igual: un
  // [[attachment:…]] sale sin resolver hasta que llegan, y entonces se vuelve a componer.
  private adjuntos: Adjuntos | undefined;
  // Sin las dos entradas, lo compuesto no sería la página: no se compone, y dice "actualizando".
  private conTexto = false;
  private conEnlaces = false;
  private sucio = false;
  private pidiendo = false;
  private plazo: unknown;
  private parado = false;

  constructor(opciones: {
    componer: Componedor;
    leerTexto: () => string;
    pintor: PintorVistaPrevia;
    espera?: number;
    reloj?: Temporizador;
  }) {
    this.componer = opciones.componer;
    this.leerTexto = opciones.leerTexto;
    this.pintor = opciones.pintor;
    this.espera = opciones.espera ?? ESPERA_VISTA_PREVIA;
    this.reloj = opciones.reloj ?? RELOJ;
  }

  /** El texto cambió (o es otro: se abrió o se recargó). */
  cambioElTexto(): void {
    this.conTexto = true;
    this.marcar();
  }

  /** El mapa de enlaces de la KB cambió (llega con el índice). */
  cambiaronLosEnlaces(enlaces: Record<string, Destino>): void {
    this.enlaces = enlaces;
    this.conEnlaces = true;
    this.marcar();
  }

  /** Las páginas de la KB en su papelera cambiaron (kb/query.titles, tras cada índice). */
  cambiaronLasBorradas(borradas: Record<string, string>): void {
    this.borradas = borradas;
    this.marcar();
  }

  /** Los adjuntos del nodo llegaron (o cambiaron). */
  cambiaronLosAdjuntos(adjuntos: Adjuntos): void {
    this.adjuntos = adjuntos;
    this.marcar();
  }

  /**
   * Para del todo (la vista se desmonta, ADR-0020): quita el plazo pendiente, no compone más, y lo que
   * estaba componiéndose no se pinta.
   */
  parar(): void {
    this.parado = true;
    if (this.plazo !== undefined) this.reloj.quitar(this.plazo);
    this.plazo = undefined;
  }

  private marcar(): void {
    if (this.parado) return;
    this.sucio = true;
    this.pintor.estado({ estado: "actualizando" });
    if (this.plazo !== undefined) this.reloj.quitar(this.plazo);
    this.plazo = this.reloj.poner(() => {
      this.plazo = undefined;
      this.pedir();
    }, this.espera);
  }

  private pedir(): void {
    // Una a la vez, no mientras se sigue escribiendo (el plazo la pedirá) y con las dos entradas.
    if (this.parado || this.pidiendo || !this.sucio || this.plazo !== undefined) return;
    if (!this.conTexto || !this.conEnlaces) return;
    this.pidiendo = true;
    this.sucio = false;
    const entrada: EntradaComposicion = {
      texto: this.leerTexto(),
      enlaces: this.enlaces,
      ...(Object.keys(this.borradas).length === 0 ? {} : { borradas: this.borradas }),
      ...(this.adjuntos === undefined ? {} : { adjuntos: this.adjuntos }),
    };
    this.componer(entrada)
      .then((c) => {
        if (this.parado) return;
        this.pintor.pintar(c.html);
        // Si cambió algo mientras, lo que se ve aún no es lo último: sigue "actualizando".
        if (!this.sucio) {
          this.pintor.estado({
            estado: "al-dia",
            diagnosticos: [...new Set(c.diagnosticos.map((d) => d.kind))],
          });
        }
      })
      .catch((e: unknown) => {
        // El fallo es de un texto que ya no es el último si cambió algo mientras: sigue
        // "actualizando" y lo dirá la composición siguiente.
        if (this.sucio || this.parado) return;
        this.pintor.estado({
          estado: "error",
          mensaje: e instanceof Error ? e.message : String(e),
        });
      })
      .finally(() => {
        this.pidiendo = false;
        this.pedir();
      });
  }
}

/** Avisa de cada cambio del texto de la vista, también cuando el estado se sustituye (recargar). */
export function avisarCambiosDeTexto(alCambiar: () => void) {
  return ViewPlugin.fromClass(
    class {
      constructor() {
        // Un estado nuevo (al abrir, o setState al recargar) crea el plugin otra vez: otro texto.
        alCambiar();
      }
      update(u: ViewUpdate): void {
        if (u.docChanged) alCambiar();
      }
    },
  );
}

/**
 * Para el marco: solo estilos en línea y nada de fuera. form-action y base-uri no caen en
 * default-src: van aparte (sin ellos, solo el sandbox pararía un formulario).
 */
export const CSP_MARCO =
  "default-src 'none'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'";

/**
 * De dónde puede sacar imágenes el marco de una página de la KB `kb`: solo de la ruta de sus adjuntos
 * en este servidor (src/mae-org/adjuntos.ts), con el origen de la página (una fuente con ruta lo
 * necesita: 'self' no lleva ruta). undefined si `origen` o `kb` no tienen su forma: entonces, ninguna.
 */
export function fuenteDeImagenes(origen: string, kb: string): string | undefined {
  if (!esKbId(kb)) return undefined;
  let u: URL;
  try {
    u = new URL(origen);
  } catch {
    return undefined;
  }
  if ((u.protocol !== "https:" && u.protocol !== "http:") || u.origin !== origen) return undefined;
  return `${origen}/_/kb/${kb}/blobs/`;
}

/** La CSP del marco: CSP_MARCO y, con `imagenes` (fuenteDeImagenes), img-src solo para ella. */
export function cspDelMarco(imagenes?: string): string {
  return imagenes === undefined ? CSP_MARCO : `${CSP_MARCO}; img-src ${imagenes}`;
}

/**
 * Los colores del tema de la página que lleva el marco: sus variables (las del editor, resueltas) se
 * copian en la raíz del marco al cargarlo y cada vez que cambian el modo o la paleta (temaDelMarco).
 * Sin ellas (antes de la primera copia), los colores claros de siempre.
 */
export const VARIABLES_DEL_TEMA: Readonly<Record<string, string>> = {
  "--marco-fondo": "--fondo",
  "--marco-texto": "--texto",
  "--marco-titulo": "--titulo",
  "--marco-enlace": "--secondary",
  "--marco-apagado": "--gray",
  "--marco-borde": "--lightgray",
  "--marco-codigo-fondo": "--codigo-fondo",
  "--marco-codigo-texto": "--codigo-texto",
  "--marco-enlace-encima": "--tertiary",
  "--marco-resalte": "--highlight",
  "--marco-panel": "--lightgray",
  "--marco-letra": "--bodyFont",
  "--marco-letra-titulos": "--headerFont",
  "--marco-letra-codigo": "--codeFont",
};

// El ritmo de la página del sitio de Quartz (sus estilos: texto de 1rem con 1,6rem de interlínea,
// párrafos a 1rem, títulos de 1,4/1,12/1rem con su margen de arriba). Los enlaces, como en el sitio de
// la documentación (su enlaces.scss): con el peso del texto, sin fondo y con un subrayado fino; en
// seminegrita y resaltados, en una página con muchas referencias parecían seleccionados.
// mae-org compone los apartados de primer nivel como h1: van a la medida del h2 del sitio, porque el
// título de la página (fuera del marco) es el h1. Leyendo, el marco no tiene márgenes ni desplazamiento
// propios: crece con la página (pintorDeMarco) y se lee en la columna del título.
const ESTILO_MARCO = `
body { margin: 0; padding: 1em 1.5em; font-family: var(--marco-letra, system-ui, sans-serif);
  font-size: 1rem; background: var(--marco-fondo, #fff); color: var(--marco-texto, #111);
  overflow-wrap: break-word; }
html[data-lectura] { overflow: hidden; }
html[data-lectura] body { padding: 0 0 1rem; }
p, li, tbody { line-height: 1.6rem; }
p { margin: 1rem 0; }
li > p { margin: 0; }
h1, h2, h3, h4, h5, h6 { font-family: var(--marco-letra-titulos, inherit);
  color: var(--marco-titulo, inherit); line-height: normal; margin-bottom: 1rem; }
h1 { font-size: 1.4rem; margin-top: 1.9rem; }
h2 { font-size: 1.12rem; margin-top: 1.62rem; }
h3, h4, h5, h6 { font-size: 1rem; margin-top: 1.5rem; }
a { color: var(--marco-enlace, #0645ad); font-weight: inherit; text-decoration: underline;
  text-decoration-thickness: 1px; text-underline-offset: 0.18em; transition: color 0.2s; }
a:hover { color: var(--marco-enlace-encima, #0645ad); text-decoration-thickness: 2px; }
pre, code { font-family: var(--marco-letra-codigo, ui-monospace, monospace); }
code { font-size: 0.9em; background: var(--marco-panel, #f2f2f2); border-radius: 5px;
  padding: 0.1rem 0.2rem; }
pre { background: var(--marco-codigo-fondo, #f2f2f2); color: var(--marco-codigo-texto, inherit);
  border: 1px solid var(--marco-panel, #ccc); border-radius: 5px; padding: 0.5rem; overflow-x: auto; }
pre > code { background: none; padding: 0; font-size: 0.85rem; color: inherit; }
table { border-collapse: collapse; display: block; max-width: 100%; overflow-x: auto; margin: 1rem 0; }
th { text-align: left; border-bottom: 2px solid var(--marco-apagado, #888); padding: 0.4rem 0.7rem; }
td { padding: 0.2rem 0.7rem; }
blockquote { border-left: 3px solid var(--marco-enlace, #ccc); margin: 1rem 0; padding-left: 1rem; }
hr { border: none; height: 1px; background: var(--marco-panel, #ccc); margin: 2rem auto; }
img { max-width: 100%; }
.plegar { float: left; clear: left; box-sizing: border-box; display: flex; align-items: center;
  justify-content: center; width: 1.5rem; min-width: 24px; height: 1.5rem; min-height: 24px;
  margin: 0.2rem 0.35rem 0 0; padding: 0; border: 1px solid transparent; border-radius: 4px;
  background: none; color: var(--marco-texto, inherit); font: inherit; cursor: pointer; }
.plegar::before { content: ""; width: 0.45rem; height: 0.45rem; border-right: 2px solid;
  border-bottom: 2px solid; transform: translateX(-0.1rem) rotate(-45deg); }
.plegar[aria-expanded="true"]::before { transform: translateY(-0.1rem) rotate(45deg); }
.plegar:hover { color: var(--marco-enlace, inherit); border-color: var(--marco-panel, #ccc); }
.plegar:focus-visible { outline: 2px solid var(--marco-enlace, #0645ad); outline-offset: 1px; }
.plegar + :is(h1, h2, h3, h4, h5, h6) { cursor: pointer; }
section[data-plegada] > :not(.plegar, .plegar + *) { display: none; }
.copiar-apartado { display: inline-flex; align-items: center; justify-content: center;
  vertical-align: middle; width: 1.5rem; min-width: 24px; height: 1.5rem; min-height: 24px;
  margin-left: 0.4rem; padding: 0; border: 1px solid transparent; border-radius: 4px;
  background: none; color: var(--marco-apagado, #666); font: inherit; font-size: 0.8rem;
  cursor: pointer; opacity: 0; }
.copiar-apartado::before { content: "#"; }
.copiar-apartado[data-copiado]::before { content: "\\2713"; }
:is(h1, h2, h3, h4, h5, h6):hover > .copiar-apartado, .copiar-apartado:focus-visible,
.copiar-apartado[data-copiado] { opacity: 1; }
.copiar-apartado:hover { color: var(--marco-enlace, inherit); border-color: var(--marco-panel, #ccc); }
.copiar-apartado:focus-visible { outline: 2px solid var(--marco-enlace, #0645ad); outline-offset: 1px; }
@media (hover: none) { .copiar-apartado { opacity: 0.6; } }
`;

/** Copia el tema de esta página (sus variables, resueltas) en la raíz del documento del marco. */
export function temaDelMarco(
  destino: HTMLElement,
  origen: Element = document.documentElement,
): void {
  const c = getComputedStyle(origen);
  for (const [suya, nuestra] of Object.entries(VARIABLES_DEL_TEMA)) {
    const v = c.getPropertyValue(nuestra).trim();
    if (v === "") destino.style.removeProperty(suya);
    else destino.style.setProperty(suya, v);
  }
  destino.style.colorScheme = c.colorScheme;
}

/**
 * El documento del marco de la vista previa, vacío: el HTML de cada composición va a su cuerpo. Los
 * clics en enlaces los lleva la página (pintorDeMarco). Sin <base>: el marco srcdoc hereda la CSP de
 * la página que sirve el servidor (base-uri 'none').
 */
export function documentoVistaPrevia(imagenes?: string): string {
  return (
    `<!doctype html><html lang="es"><head><meta charset="utf-8">` +
    `<meta http-equiv="Content-Security-Policy" content="${cspDelMarco(imagenes)}">` +
    `<style>${ESTILO_MARCO}</style></head><body></body></html>`
  );
}

/**
 * El sandbox del marco: sin allow-scripts, nada de lo que llegue se ejecuta; sin allow-forms, no se
 * envía nada; sin allow-popups, un enlace no abre ventanas por sí mismo (una abierta con
 * rel="opener" llegaría a esta página). allow-same-origin deja a la página escribir en su cuerpo
 * (así no se recarga con cada tecla y no pierde el desplazamiento) y llevar los clics; sin scripts
 * dentro, el marco no puede usarlo.
 */
export const SANDBOX_MARCO = "allow-same-origin";

export type DestinoDelClic =
  { tipo: "dentro"; id: string } | { tipo: "app"; url: string } | { tipo: "fuera"; url: string };

/**
 * Adónde lleva un clic en un enlace del marco: "#…" (notas al pie, encabezados), dentro del marco;
 * una ruta de la app en el mismo origen que `base` (rutas.ts: otra página de la KB, su índice…), a
 * ella en la misma pestaña (`url`: la ruta, su consulta y su ancla); otro http(s), a otra pestaña;
 * cualquier otra cosa (javascript:, data:…), a ninguna parte.
 */
export function destinoDelClic(enlace: string | null, base: string): DestinoDelClic | undefined {
  // Como el navegador: los espacios de los extremos no cuentan.
  const href = enlace?.trim();
  if (!href) return undefined;
  if (href.startsWith("#")) {
    try {
      return { tipo: "dentro", id: decodeURIComponent(href.slice(1)) };
    } catch {
      return undefined;
    }
  }
  let url: URL;
  try {
    url = new URL(href, base);
  } catch {
    return undefined;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
  let origen: string;
  try {
    origen = new URL(base).origin;
  } catch {
    origen = "";
  }
  if (url.origin === origen && leerRuta(url.pathname) !== null)
    return { tipo: "app", url: `${url.pathname}${url.search}${url.hash}` };
  return { tipo: "fuera", url: url.href };
}

const XLINK = "http://www.w3.org/1999/xlink";

/** Lo que hace falta de un nodo del marco (otro reino: instanceof no vale). */
interface NodoDelMarco {
  nodeType: number;
  localName?: string;
  parentNode: NodoDelMarco | null;
  getAttribute?(nombre: string): string | null;
  getAttributeNS?(ns: string, nombre: string): string | null;
}

/**
 * El enlace en el que cae un clic, si lo hay: el objetivo o uno de sus antepasados con destino, sea
 * lo que sea (un <a> de HTML o de SVG, con href o con el xlink:href de SVG 1.1, un <area>, o lo que
 * siga un navegador: Firefox sigue el href de cualquier elemento de MathML). Su destino, tal cual.
 */
export function enlaceDelClic(objetivo: unknown): { href: string } | undefined {
  for (let n = objetivo as NodoDelMarco | null; n; n = n.parentNode) {
    if (n.nodeType !== 1) continue;
    const href = n.getAttribute?.("href") ?? n.getAttributeNS?.(XLINK, "href") ?? null;
    if (href !== null) return { href };
  }
  return undefined;
}

/** Lo que la página necesita saber de lo pintado: para el tiempo de lectura y «Contraer todo». */
export interface LoPintado {
  /** Las palabras del texto compuesto (modo-pagina.ts, countWords). */
  words: number;
  /** Cuántos apartados se pueden plegar. */
  sections: number;
  /** Lo que haría «Contraer todo» ahora. */
  collapseAll: "collapse" | "expand";
}

/** Un apartado plegable: una sección de mae-org que empieza por su encabezado (tras su botón, si ya lo
 * lleva). */
function encabezadoDe(seccion: Element): Element | undefined {
  let h = seccion.firstElementChild;
  if (h?.classList.contains("plegar")) h = h.nextElementSibling;
  return h && /^H[1-6]$/.test(h.tagName) ? h : undefined;
}

/**
 * El pintor de la página: crea el iframe dentro de `contenedor` (con el sandbox y el documento puestos
 * antes de entrar en la página, así su única carga es la suya), lleva los clics en sus enlaces y
 * pinta el estado en `elEstado`. `html()`: lo último que se pintó, tal cual (para las pruebas de la misma composición).
 *
 * Leyendo (`leer(true)`), el marco crece con la página: su alto es el de su documento, medido cada
 * vez que se pinta, se pliega algo o cambia su ancho. Cada apartado lleva su botón de plegar (creado
 * con createElement en el documento del marco, sin HTML de un texto), y lo plegado sigue plegado
 * cuando la página se vuelve a componer. `alPintar`, con lo pintado, tras cada cambio. `destroy()`, al
 * desmontar la vista: suelta lo que observa y escucha fuera del marco.
 */
export function pintorDeMarco(
  contenedor: HTMLElement,
  elEstado: HTMLElement,
  alPintar: (p: LoPintado) => void = () => undefined,
  kb?: string,
): PintorVistaPrevia & {
  html(): string | undefined;
  leer(activa: boolean): void;
  plegarTodo(): void;
  irAlApartado(n: number): void;
  irAlAncla(ancla: string): void;
  copiarApartados(f: (ancla: string, boton: HTMLButtonElement) => void): void;
  trasPintar(f: (doc: Document) => void): void;
  destroy(): void;
} {
  const t = PAGE_TEXT[uiLanguage()];
  const marco = document.createElement("iframe");
  marco.title = t.frameTitle;
  marco.setAttribute("sandbox", SANDBOX_MARCO);
  marco.setAttribute("referrerpolicy", "no-referrer");
  // Las imágenes de la página: solo los adjuntos de su KB (cspDelMarco).
  const imagenes = kb === undefined ? undefined : fuenteDeImagenes(location.origin, kb);
  marco.srcdoc = htmlDeVistaPrevia(documentoVistaPrevia(imagenes));
  let ultimo: string | undefined;
  let leyendo = false;
  // El apartado al que ir con el próximo pintado (ancla.ts): una vez, y luego nada.
  let ancla: string | null = null;
  // Copiar el enlace de un apartado con :ID:: con esto, cada uno lleva su botón.
  let copiarApartado: ((ancla: string, boton: HTMLButtonElement) => void) | undefined;
  // Los apartados plegados, por el id de su encabezado (o su orden, si no lo tiene).
  let plegados = new Set<string>();
  // Lo que se hace en el documento tras cada pintado (las ayudas de lectura:
  // vista-enlace.ts), antes de medir.
  const trasPintar: ((doc: Document) => void)[] = [];
  // Solo en su documento (el de srcdoc, con su CSP): si el marco se fue a otra parte (un enlace que
  // escapó), ese no tiene la CSP, y lo de mae-org no se escribe ahí.
  const suyo = () => {
    const doc = marco.contentDocument;
    return doc?.URL === "about:srcdoc" ? doc : undefined;
  };
  const secciones = (doc: Document) =>
    [...((doc.body as HTMLElement | null)?.querySelectorAll("section.org-section") ?? [])].flatMap(
      (s, i) => {
        const h = encabezadoDe(s);
        return h ? [{ seccion: s, encabezado: h, clave: h.id || `#${String(i)}` }] : [];
      },
    );
  // El alto, el del documento: solo leyendo (editando, el marco llena su panel y se desplaza solo).
  const medir = () => {
    if (!leyendo) {
      marco.style.removeProperty("height");
      return;
    }
    // Mientras su documento se carga, aún sin raíz (o sin cuerpo): se queda el alto de antes, y load
    // vuelve a medir.
    const raiz = suyo()?.documentElement as HTMLElement | null | undefined;
    if (!raiz) return;
    marco.style.height = `${String(Math.ceil(raiz.getBoundingClientRect().height))}px`;
  };
  // Con otro ancho, otras líneas: se vuelve a medir. Solo el ancho (el alto lo pone medir) y en el
  // fotograma siguiente, no dentro del aviso (sería un bucle de ResizeObserver).
  let ancho = -1;
  const tamano = new ResizeObserver((cambios) => {
    const w = cambios[0]?.contentRect.width ?? ancho;
    if (w === ancho) return;
    ancho = w;
    requestAnimationFrame(medir);
  });
  tamano.observe(marco);
  const avisar = (doc: Document) => {
    const claves = secciones(doc).map((s) => s.clave);
    alPintar({
      words: countWords(doc.body.textContent),
      sections: claves.length,
      collapseAll: collapseAllAction(claves, plegados),
    });
  };
  const plegar = (doc: Document) => {
    for (const { seccion, clave } of secciones(doc)) {
      const plegado = plegados.has(clave);
      seccion.toggleAttribute("data-plegada", plegado);
      seccion.querySelector(":scope > .plegar")?.setAttribute("aria-expanded", String(!plegado));
    }
    medir();
    avisar(doc);
  };
  // Ir a `destino`: lo que está en un apartado plegado no se ve, y se despliegan los suyos antes.
  const irA = (doc: Document, destino: Element | null | undefined) => {
    let cambio = false;
    for (let s = destino?.parentElement; s; s = s.parentElement) {
      const clave = s.querySelector(":scope > .plegar")?.getAttribute("data-seccion");
      if (clave && plegados.delete(clave)) cambio = true;
    }
    if (cambio) plegar(doc);
    destino?.scrollIntoView();
  };
  // El tema de la página, también cuando cambian el modo o la paleta (los atributos de <html>) o el
  // modo del sistema: sin recargar el marco.
  const retemar = () => {
    const doc = suyo();
    if (doc) temaDelMarco(doc.documentElement);
    medir();
  };
  const atributos = new MutationObserver(retemar);
  atributos.observe(document.documentElement, { attributes: true });
  const alSoltar = new AbortController();
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", retemar, {
    signal: alSoltar.signal,
  });
  // Mientras el documento se carga, ya es el suyo pero aún sin cuerpo: entonces se espera a su load.
  const escribir = () => {
    const doc = suyo();
    const cuerpo = doc?.body as HTMLElement | null | undefined;
    if (!doc || !cuerpo || ultimo === undefined) return;
    cuerpo.innerHTML = htmlDeVistaPrevia(ultimo);
    // Ya está escrito en el marco (no antes de su load): lo mira el rastreo de lo servido.
    marco.dataset["painted"] = "1";
    // Las palabras, antes de los botones (que no tienen texto, pero así no depende de ello).
    for (const { seccion, encabezado, clave } of secciones(doc)) {
      const b = doc.createElement("button");
      b.type = "button";
      b.className = "plegar";
      b.dataset["seccion"] = clave;
      b.setAttribute("aria-label", encabezado.textContent);
      seccion.insertBefore(b, encabezado);
    }
    // El botón de copiar el enlace, dentro del encabezado de cada apartado con :ID: (sin texto: no
    // cuenta en las palabras ni en el nombre del de plegar; el signo lo pone la hoja).
    if (copiarApartado !== undefined)
      for (const { seccion, encabezado } of secciones(doc)) {
        const a = anclaDeSeccion(seccion);
        if (a === null) continue;
        const b = doc.createElement("button");
        b.type = "button";
        b.className = "copiar-apartado";
        b.dataset["ancla"] = a;
        b.setAttribute("aria-label", t.copySectionLink);
        b.title = t.copySectionLink;
        encabezado.append(b);
      }
    for (const f of trasPintar) f(doc);
    plegar(doc);
    if (ancla !== null) {
      const s = seccionDeAncla(doc, ancla);
      ancla = null;
      if (s) irA(doc, encabezadoDe(s) ?? s);
    }
  };
  // Cada carga: si no es la suya, vuelve a su documento; si lo es, se llevan sus clics y vuelve a
  // tener lo último.
  marco.addEventListener("load", () => {
    const doc = suyo();
    if (!doc) {
      delete marco.dataset["painted"];
      marco.srcdoc = htmlDeVistaPrevia(documentoVistaPrevia(imagenes));
      return;
    }
    temaDelMarco(doc.documentElement);
    doc.documentElement.toggleAttribute("data-lectura", leyendo);
    const llevar = (ev: MouseEvent) => {
      const enlace = enlaceDelClic(ev.target);
      if (!enlace) return;
      ev.preventDefault();
      const d = destinoDelClic(enlace.href, location.href);
      if (d?.tipo === "dentro") irA(doc, doc.getElementById(d.id));
      // Una página de la app, en esta pestaña y sin recargar, como un enlace del explorador; con Ctrl,
      // ⌘ o Mayús, en otra, como haría el navegador con un enlace de la página.
      // La consulta de la vista (en desarrollo, el editor de pruebas) va con ella: el href no la lleva.
      else if (d?.tipo === "app") {
        const url = conConsulta(d.url, consultaDe(location.search));
        if (ev.ctrlKey || ev.metaKey || ev.shiftKey)
          window.open(url, "_blank", "noopener,noreferrer");
        else irAPagina(url);
      }
      // Sin opener ni referer: la pestaña nueva no llega a esta página.
      else if (d !== undefined) window.open(d.url, "_blank", "noopener,noreferrer");
    };
    // El botón central no pasa por aquí: el navegador abre otra pestaña por su cuenta, también sin
    // opener ni sandbox, y no la abre para javascript: ni data: (lo fija vista-previa.spec.ts).
    doc.addEventListener("click", llevar, true);
    // Copiar el enlace de un apartado: antes que plegar (el botón está dentro del encabezado).
    doc.addEventListener(
      "click",
      (ev) => {
        const b = (ev.target as Element | null)?.closest(".copiar-apartado");
        const a = b?.getAttribute("data-ancla");
        if (!b || !a || copiarApartado === undefined) return;
        ev.preventDefault();
        ev.stopPropagation();
        copiarApartado(a, b as HTMLButtonElement);
      },
      true,
    );
    // Plegar un apartado: su botón, o su encabezado (fuera de un enlace).
    doc.addEventListener("click", (ev) => {
      const objetivo = ev.target as Element | null;
      if (!objetivo || enlaceDelClic(objetivo)) return;
      let boton = objetivo.closest(".plegar");
      const h = objetivo.closest("h1, h2, h3, h4, h5, h6");
      if (!boton && h?.previousElementSibling?.classList.contains("plegar"))
        boton = h.previousElementSibling;
      const clave = boton?.getAttribute("data-seccion");
      if (!clave) return;
      if (!plegados.delete(clave)) plegados.add(clave);
      plegar(doc);
    });
    escribir();
  });
  contenedor.append(marco);
  return {
    pintar(html) {
      ultimo = html;
      escribir();
    },
    html: () => ultimo,
    destroy() {
      atributos.disconnect();
      tamano.disconnect();
      alSoltar.abort();
    },
    trasPintar(f) {
      trasPintar.push(f);
    },
    leer(activa) {
      leyendo = activa;
      // Mientras se carga, sin raíz: load lo pone.
      (suyo()?.documentElement as HTMLElement | null | undefined)?.toggleAttribute(
        "data-lectura",
        activa,
      );
      medir();
    },
    irAlApartado(n) {
      const doc = suyo();
      if (doc) irA(doc, secciones(doc)[n]?.encabezado);
    },
    irAlAncla(a) {
      ancla = a;
    },
    copiarApartados(f) {
      copiarApartado = f;
      escribir();
    },
    plegarTodo() {
      const doc = suyo();
      if (!doc) return;
      plegados = afterCollapseAll(
        secciones(doc).map((s) => s.clave),
        plegados,
      );
      plegar(doc);
    },
    estado(e) {
      elEstado.dataset["estado"] = e.estado;
      elEstado.textContent =
        e.estado === "al-dia"
          ? e.diagnosticos.length > 0
            ? t.upToDateWarns(e.diagnosticos.join(", "))
            : t.upToDate
          : e.estado === "actualizando"
            ? t.updating
            : t.renderFailed(e.mensaje);
    },
  };
}
