// SPDX-License-Identifier: GPL-3.0-or-later
// Resaltado del documento entero con la operación `syntax` de mae-org (desde mae-org-v0.2.0): cada nodo
// y cada símbolo estructural del análisis, con su tipo, menos el texto llano, los espacios y los
// finales de línea. El tipo da la clase CSS; nada de expresiones regulares propias (ADR-0003).
//
// El reanálisis por sección (`syntaxSection`) llegará más adelante, con el flujo de cambios del
// editor: aquí se resalta siempre el texto entero.
//
// Para el estilo: un tramo HEADLINE cubre el encabezado con todo su subárbol, y los de los objetos
// (BOLD, LINK…) incluyen el espacio que los sigue, como en org-element. El encabezado se pinta con
// org-stars, org-headline-title y compañía, no con org-headline.
import type { MaeOrg } from "mae-org";
import { conversorUtf8aUtf16 } from "./posiciones";

export interface Decoracion {
  /** Inicio, en unidades UTF-16. */
  desde: number;
  /** Fin (excluido), en unidades UTF-16. */
  hasta: number;
  clase: string;
}

/** La clase CSS de un tipo de mae-org: "HEADLINE_TITLE" da "org-headline-title". */
export function claseDe(tipo: string): string {
  return `org-${tipo.toLowerCase().replaceAll("_", "-")}`;
}

export function resaltar(maeOrg: MaeOrg, texto: string): Decoracion[] {
  const { kinds, spans } = maeOrg.syntax({ text: texto });
  if (spans.length % 3 !== 0) {
    throw new Error(`syntax devolvió ${String(spans.length)} números: no son tríos`);
  }
  const clases = kinds.map(claseDe);
  const aUtf16 = conversorUtf8aUtf16(texto);
  const decoraciones: Decoracion[] = [];
  for (let i = 0; i < spans.length; i += 3) {
    const [tipo, inicio, fin] = [spans[i] ?? -1, spans[i + 1] ?? 0, spans[i + 2] ?? 0];
    const clase = clases[tipo];
    if (clase === undefined) {
      throw new Error(`syntax devolvió un tipo fuera de kinds: ${String(tipo)}`);
    }
    if (fin < inicio) {
      throw new Error(`syntax devolvió un tramo al revés: ${String(inicio)}-${String(fin)}`);
    }
    if (fin > inicio) decoraciones.push({ desde: aUtf16(inicio), hasta: aUtf16(fin), clase });
  }
  // mae-org da el orden del documento (por inicio; a igual inicio, el padre antes que sus hijos), y
  // MAE lo fija con una prueba (2026-11-08). Se comprueba en una pasada y solo si no se cumple se
  // ordena: por inicio y, a igual inicio, el más largo primero (sort es estable: a igual tramo queda
  // el orden de mae-org, que anida bien).
  if (!enOrden(decoraciones)) decoraciones.sort((a, b) => a.desde - b.desde || b.hasta - a.hasta);
  return decoraciones;
}

/** Si las decoraciones van por inicio y, a igual inicio, de la más larga a la más corta. */
export function enOrden(decoraciones: readonly Decoracion[]): boolean {
  for (let i = 1; i < decoraciones.length; i++) {
    const a = decoraciones[i - 1];
    const b = decoraciones[i];
    if (!a || !b) continue;
    if (b.desde < a.desde || (b.desde === a.desde && b.hasta > a.hasta)) return false;
  }
  return true;
}
