// SPDX-License-Identifier: GPL-3.0-or-later
// La composición de una página: la usan la vista previa del editor (en el Worker) y el almacén de
// lectura (en el servidor). Las dos tienen que salir del mismo compositor con las mismas
// entradas; por eso las dos llaman a esta función y no arman la petición cada una por su lado.
//
// La hora de las macros (time, modification-time...) está fijada por construcción: mae-org no lee
// el reloj y las compone como la época (1970) con un diagnóstico macro_environment. Una prueba lo
// fija; si mae-org llega a aceptar una hora, entrará aquí como entrada explícita.
import type { MaeOrg, Request } from "mae-org";
import { comprobarHtml } from "./lista-cerrada.ts";

export interface Destino {
  href: string;
  title?: string | null;
}

export interface EntradaComposicion {
  /** El cuerpo org del nodo, tal cual. */
  texto: string;
  /** Mapa de enlaces: identificador de nodo → destino. */
  enlaces: Record<string, Destino>;
}

export interface Composicion {
  html: string;
  diagnosticos: { kind: string; start: number; end: number }[];
}

export function peticionComposicion(entrada: EntradaComposicion): Request {
  return {
    text: entrada.texto,
    resolver: { targets: entrada.enlaces },
  };
}

/**
 * La página compuesta, si cabe en la lista cerrada (src/mae-org/lista-cerrada.ts); si no, lanza
 * FueraDeLista: una salida que no pasa es un error de composición, nunca una página.
 */
export function componer(maeOrg: MaeOrg, entrada: EntradaComposicion): Composicion {
  const r = maeOrg.renderHtml(peticionComposicion(entrada));
  comprobarHtml(r.body);
  return { html: r.body, diagnosticos: r.diagnostics };
}
