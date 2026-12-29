// SPDX-License-Identifier: GPL-3.0-or-later
// La composición de una página: la usan la vista previa del editor (en el Worker) y el almacén de
// lectura (en el servidor). Las dos tienen que salir del mismo compositor con las mismas
// entradas; por eso las dos llaman a esta función y no arman la petición cada una por su lado.
//
// La hora de las macros (time, modification-time...) está fijada por construcción: mae-org no lee
// el reloj y las compone como la época (1970) con un diagnóstico macro_environment. Una prueba lo
// fija; si mae-org llega a aceptar una hora, entrará aquí como entrada explícita.
import type { MaeOrg, Request } from "mae-org";
import { mapaDeAdjuntos, type Adjuntos } from "./adjuntos.ts";
import { comprobarHtml } from "./lista-cerrada.ts";
import { unresolvedIds } from "./enlaces.ts";

export interface Destino {
  href: string;
  title?: string | null;
}

export interface EntradaComposicion {
  /** El cuerpo org del nodo, tal cual. */
  texto: string;
  /** Mapa de enlaces: identificador de nodo → destino. */
  enlaces: Record<string, Destino>;
  /**
   * Los adjuntos del nodo (src/mae-org/adjuntos.ts), cuando se saben. Sin ellos, un
   * [[attachment:…]] se compone como antes (sin resolver) y la página no lleva ninguna imagen.
   */
  adjuntos?: Adjuntos;
  /**
   * Las páginas de la KB que están en su papelera (ADR-125 D6 de MAE: `deleted` de kb/query.titles):
   * identificador → el título que tenían. Un enlace a una de ellas se compone «borrado», no «sin
   * resolver»; mae-org da por viva una que también está en `enlaces`.
   */
  borradas?: Record<string, string>;
  /**
   * Lo que dice un enlace sin resolver y sin descripción (por omisión, el «[?]» de mae-org). En la
   * vista de lectura, «restringido» (src/editor/cross-kb-links.ts): igual para una página que no
   * existe y para una de otra KB que quien lee no puede leer.
   */
  unresolvedText?: string;
  /** Que la composición diga qué [[id:…]] no están en `enlaces` (Composicion.unresolved). */
  listUnresolved?: boolean;
}

export interface Composicion {
  html: string;
  diagnosticos: { kind: string; start: number; end: number }[];
  /** Con listUnresolved: los [[id:…]] del texto que no están en `enlaces` (unresolvedIds). */
  unresolved?: string[];
}

/**
 * La petición a mae-org. `destinos`: los de los enlaces del texto (destinosDeAdjuntos), para el mapa
 * de adjuntos; sin adjuntos, no hace falta.
 */
export function peticionComposicion(
  entrada: EntradaComposicion,
  destinos: readonly string[] = [],
): Request {
  const resolver: NonNullable<Request["resolver"]> = { targets: entrada.enlaces };
  if (entrada.adjuntos !== undefined)
    resolver.attachments = mapaDeAdjuntos(entrada.adjuntos, destinos);
  if (entrada.borradas !== undefined && Object.keys(entrada.borradas).length > 0)
    resolver.deleted = entrada.borradas;
  if (entrada.unresolvedText !== undefined) resolver.placeholder = entrada.unresolvedText;
  return {
    text: entrada.texto,
    resolver,
  };
}

/**
 * Los destinos de los enlaces [[attachment:…]] del texto, tal como los busca mae-org en el mapa
 * (links[].target de su semántica): así uno que el nodo no tiene sale «missing», y no sin resolver.
 * Solo si hay adjuntos y el texto nombra alguno: la semántica es otro análisis del texto entero.
 */
export function destinosDeAdjuntos(maeOrg: MaeOrg, entrada: EntradaComposicion): string[] {
  if (entrada.adjuntos === undefined || !/attachment:/i.test(entrada.texto)) return [];
  return maeOrg
    .semantics({ text: entrada.texto })
    .semantics.links.map((l) => l.target)
    .filter((t) => t.startsWith("attachment:"));
}

/**
 * La página compuesta, si cabe en la lista cerrada (src/mae-org/lista-cerrada.ts); si no, lanza
 * FueraDeLista: una salida que no pasa es un error de composición, nunca una página.
 */
export function componer(maeOrg: MaeOrg, entrada: EntradaComposicion): Composicion {
  const r = maeOrg.renderHtml(peticionComposicion(entrada, destinosDeAdjuntos(maeOrg, entrada)));
  comprobarHtml(r.body, entrada.adjuntos?.kb);
  const c: Composicion = { html: r.body, diagnosticos: r.diagnostics };
  if (entrada.listUnresolved === true)
    c.unresolved = unresolvedIds(maeOrg, entrada.texto, entrada.enlaces);
  return c;
}
