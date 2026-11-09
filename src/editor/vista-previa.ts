// SPDX-License-Identifier: GPL-3.0-or-later
// La vista previa del nodo en el editor: la página tal como la compondrá el lector, del mismo
// compositor (mae-org, `renderHtml`, en su Worker) y con las mismas entradas: el texto y el mapa
// de enlaces de la KB (src/mae-org/enlaces.ts).
//
// Se compone cuando el texto (o el mapa) lleva `espera` ms sin cambiar, una composición a la vez; lo
// que cambie mientras se compone vuelve a componerse al acabar. Mientras lo que se ve no es lo último,
// lo dice ("actualizando"), y si mae-org no puede componer, también, con lo último que se compuso
// a la vista (nunca en blanco).
//
// El HTML va a un iframe aislado: sin scripts (sandbox sin allow-scripts) y sin pedir nada fuera
// (CSP default-src 'none'). mae-org es el saneador (docs/arquitectura.org, frontera XSS); esto es una
// segunda barrera, porque la página del editor tiene la sesión con el demonio.
//
// La lógica está en ControlVistaPrevia, sin DOM (la prueban las pruebas de Node).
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
  private sucio = false;
  private pidiendo = false;
  private vivo = true;
  private plazo: unknown;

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
    this.marcar();
  }

  /** El mapa de enlaces de la KB cambió (llega con el índice). */
  cambiaronLosEnlaces(enlaces: Record<string, Destino>): void {
    this.enlaces = enlaces;
    this.marcar();
  }

  destruir(): void {
    this.vivo = false;
    if (this.plazo !== undefined) this.reloj.quitar(this.plazo);
    this.plazo = undefined;
  }

  private marcar(): void {
    if (!this.vivo) return;
    this.sucio = true;
    this.pintor.estado({ estado: "actualizando" });
    if (this.plazo !== undefined) this.reloj.quitar(this.plazo);
    this.plazo = this.reloj.poner(() => {
      this.plazo = undefined;
      this.pedir();
    }, this.espera);
  }

  private pedir(): void {
    // Una a la vez, y no mientras se sigue escribiendo (el plazo la pedirá).
    if (this.pidiendo || !this.sucio || !this.vivo || this.plazo !== undefined) return;
    this.pidiendo = true;
    this.sucio = false;
    const entrada: EntradaComposicion = { texto: this.leerTexto(), enlaces: this.enlaces };
    this.componer(entrada)
      .then((c) => {
        if (!this.vivo) return;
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
        if (!this.vivo) return;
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

/** Para el marco: solo estilos en línea, nada de fuera, y los enlaces en otra pestaña. */
const CSP_MARCO = "default-src 'none'; style-src 'unsafe-inline'";

const ESTILO_MARCO = `
body { margin: 0; padding: 1em 1.5em; font-family: system-ui, sans-serif; line-height: 1.5; }
pre, code { font-family: ui-monospace, monospace; background: #f2f2f2; }
pre { padding: 0.5em; overflow-x: auto; }
table { border-collapse: collapse; }
td, th { border: 1px solid #ccc; padding: 0.2em 0.5em; }
`;

/** El documento del marco de la vista previa, vacío: el HTML de cada composición va a su cuerpo. */
export function documentoVistaPrevia(): string {
  return (
    `<!doctype html><html lang="es"><head><meta charset="utf-8">` +
    `<meta http-equiv="Content-Security-Policy" content="${CSP_MARCO}">` +
    `<base target="_blank"><style>${ESTILO_MARCO}</style></head><body></body></html>`
  );
}

/**
 * El sandbox del marco: sin allow-scripts, nada de lo que llegue se ejecuta. allow-same-origin deja
 * a la página escribir en su cuerpo (así no se recarga con cada tecla y no pierde el desplazamiento);
 * sin scripts dentro, el marco no puede usarlo. Los enlaces abren otra pestaña, fuera del sandbox.
 */
export const SANDBOX_MARCO = "allow-same-origin allow-popups allow-popups-to-escape-sandbox";

/**
 * El pintor de la página: crea el iframe dentro de `contenedor` (con el sandbox y el documento puestos
 * antes de entrar en la página, así su única carga es la suya) y pinta el estado en `elEstado`.
 */
export function pintorDeMarco(contenedor: HTMLElement, elEstado: HTMLElement): PintorVistaPrevia {
  const marco = document.createElement("iframe");
  marco.title = "vista previa";
  marco.setAttribute("sandbox", SANDBOX_MARCO);
  marco.setAttribute("referrerpolicy", "no-referrer");
  marco.srcdoc = documentoVistaPrevia();
  let ultimo: string | undefined;
  const escribir = () => {
    const cuerpo = marco.contentDocument?.body;
    if (cuerpo && ultimo !== undefined) cuerpo.innerHTML = ultimo;
  };
  // Si el marco se carga otra vez, vuelve a tener lo último.
  marco.addEventListener("load", escribir);
  contenedor.append(marco);
  return {
    pintar(html) {
      ultimo = html;
      escribir();
    },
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
