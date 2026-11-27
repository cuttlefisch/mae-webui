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
import { ViewPlugin, type ViewUpdate } from "@codemirror/view";
import type { Composicion, Destino, EntradaComposicion } from "../mae-org/componer.ts";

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
    const entrada: EntradaComposicion = { texto: this.leerTexto(), enlaces: this.enlaces };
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
};

const ESTILO_MARCO = `
body { margin: 0; padding: 1em 1.5em; font-family: system-ui, sans-serif; line-height: 1.5;
  background: var(--marco-fondo, #fff); color: var(--marco-texto, #111); }
h1, h2, h3, h4, h5, h6 { color: var(--marco-titulo, inherit); }
a { color: var(--marco-enlace, #0645ad); }
pre, code { font-family: ui-monospace, monospace; background: var(--marco-codigo-fondo, #f2f2f2);
  color: var(--marco-codigo-texto, inherit); }
pre { padding: 0.5em; overflow-x: auto; }
table { border-collapse: collapse; }
td, th { border: 1px solid var(--marco-borde, #ccc); padding: 0.2em 0.5em; }
blockquote { color: var(--marco-apagado, #555); border-left: 3px solid var(--marco-borde, #ccc);
  margin-left: 0; padding-left: 1em; }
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
export function documentoVistaPrevia(): string {
  return (
    `<!doctype html><html lang="es"><head><meta charset="utf-8">` +
    `<meta http-equiv="Content-Security-Policy" content="${CSP_MARCO}">` +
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

export type DestinoDelClic = { tipo: "dentro"; id: string } | { tipo: "fuera"; url: string };

/**
 * Adónde lleva un clic en un enlace del marco: "#…" (notas al pie, encabezados), dentro del marco;
 * http(s), a otra pestaña; cualquier otra cosa (javascript:, data:…), a ninguna parte.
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
  return url.protocol === "http:" || url.protocol === "https:"
    ? { tipo: "fuera", url: url.href }
    : undefined;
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

/**
 * El pintor de la página: crea el iframe dentro de `contenedor` (con el sandbox y el documento puestos
 * antes de entrar en la página, así su única carga es la suya), lleva los clics en sus enlaces y
 * pinta el estado en `elEstado`. `html()`: lo último que se pintó, tal cual (para las pruebas de la misma composición).
 */
export function pintorDeMarco(
  contenedor: HTMLElement,
  elEstado: HTMLElement,
): PintorVistaPrevia & { html(): string | undefined } {
  const marco = document.createElement("iframe");
  marco.title = "vista previa";
  marco.setAttribute("sandbox", SANDBOX_MARCO);
  marco.setAttribute("referrerpolicy", "no-referrer");
  marco.srcdoc = htmlDeVistaPrevia(documentoVistaPrevia());
  let ultimo: string | undefined;
  // Solo en su documento (el de srcdoc, con su CSP): si el marco se fue a otra parte (un enlace que
  // escapó), ese no tiene la CSP, y lo de mae-org no se escribe ahí.
  const suyo = () => {
    const doc = marco.contentDocument;
    return doc?.URL === "about:srcdoc" ? doc : undefined;
  };
  // El tema de la página, también cuando cambian el modo o la paleta (los atributos de <html>) o el
  // modo del sistema: sin recargar el marco.
  const retemar = () => {
    const doc = suyo();
    if (doc) temaDelMarco(doc.documentElement);
  };
  new MutationObserver(retemar).observe(document.documentElement, { attributes: true });
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", retemar);
  // Mientras el documento se carga, ya es el suyo pero aún sin cuerpo: entonces se espera a su load.
  const escribir = () => {
    const cuerpo = suyo()?.body as HTMLElement | null | undefined;
    if (cuerpo && ultimo !== undefined) cuerpo.innerHTML = htmlDeVistaPrevia(ultimo);
  };
  // Cada carga: si no es la suya, vuelve a su documento; si lo es, se llevan sus clics y vuelve a
  // tener lo último.
  marco.addEventListener("load", () => {
    const doc = suyo();
    if (!doc) {
      marco.srcdoc = htmlDeVistaPrevia(documentoVistaPrevia());
      return;
    }
    temaDelMarco(doc.documentElement);
    const llevar = (ev: MouseEvent) => {
      const enlace = enlaceDelClic(ev.target);
      if (!enlace) return;
      ev.preventDefault();
      const d = destinoDelClic(enlace.href, location.href);
      if (d?.tipo === "dentro") doc.getElementById(d.id)?.scrollIntoView();
      // Sin opener ni referer: la pestaña nueva no llega a esta página.
      else if (d?.tipo === "fuera") window.open(d.url, "_blank", "noopener,noreferrer");
    };
    // El botón central no pasa por aquí: el navegador abre otra pestaña por su cuenta, también sin
    // opener ni sandbox, y no la abre para javascript: ni data: (lo fija vista-previa.spec.ts).
    doc.addEventListener("click", llevar, true);
    escribir();
  });
  contenedor.append(marco);
  return {
    pintar(html) {
      ultimo = html;
      escribir();
    },
    html: () => ultimo,
    estado(e) {
      elEstado.dataset["estado"] = e.estado;
      elEstado.textContent =
        e.estado === "al-dia"
          ? e.diagnosticos.length > 0
            ? `al día; mae-org avisa: ${e.diagnosticos.join(", ")}`
            : "al día"
          : e.estado === "actualizando"
            ? "actualizando…"
            : `mae-org no pudo componer: ${e.mensaje}`;
    },
  };
}
