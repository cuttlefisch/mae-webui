// SPDX-License-Identifier: GPL-3.0-or-later
// Resaltado provisional a partir de la operación `semantics` de mae-org, hasta que llegue la
// operación `syntax` (mae-org-v0.2.0). `semantics` solo da posiciones de lo que
// tiene significado para la KB: enlaces, notas al pie, nodos con :ID:, diagnósticos y regiones que
// no se exportan. Encabezados, marcado y bloques en general esperan a `syntax`. No se completa con
// expresiones regulares propias: sería un segundo analizador (ADR-0003).
import type { MaeOrg } from "mae-org";
import { conversorUtf8aUtf16 } from "./posiciones";

export interface Decoracion {
  /** Inicio, en unidades UTF-16. */
  desde: number;
  /** Fin (excluido), en unidades UTF-16. */
  hasta: number;
  clase: string;
}

export function resaltar(maeOrg: MaeOrg, texto: string): Decoracion[] {
  const { semantics } = maeOrg.semantics({ text: texto });
  const aUtf16 = conversorUtf8aUtf16(texto);
  const decoraciones: Decoracion[] = [];
  const poner = (span: { start: number; end: number }, clase: string): void => {
    if (span.end > span.start) {
      decoraciones.push({ desde: aUtf16(span.start), hasta: aUtf16(span.end), clase });
    }
  };
  for (const enlace of semantics.links) poner(enlace.span, `org-enlace org-enlace-${enlace.kind}`);
  for (const nota of semantics.footnotes) poner(nota.span, "org-nota");
  for (const t of semantics.transclusions) poner(t.span, "org-transclusion");
  for (const r of semantics.unrendered) poner(r.span, "org-no-exportado");
  for (const d of semantics.diagnostics) poner(d.span, `org-aviso org-aviso-${d.kind}`);
  decoraciones.sort(
    (a, b) => a.desde - b.desde || b.hasta - a.hasta || a.clase.localeCompare(b.clase),
  );
  return decoraciones;
}
