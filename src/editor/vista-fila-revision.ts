// SPDX-License-Identifier: GPL-3.0-or-later
// La fila del estado de la revisión de la página (fila-revision.ts), en «Estado y prioridad»: se pide
// al montar la página y al volver a ella (el foco de la ventana); si la KB no tiene revisión de
// documentos (o no se puede leer), no se ve. Todo con textContent.
import { filaRevision } from "./fila-revision.ts";
import { llamarRevision, type Pedir } from "./revisiones.ts";

export function montarFilaRevision(
  raiz: ParentNode,
  o: { kb: string; nodo: string; revisiones: string; pedir?: Pedir },
): () => void {
  const fila = raiz.querySelector<HTMLElement>("#fila-revision");
  if (!fila) return () => undefined;
  let vivo = true;
  const pintar = async () => {
    try {
      const e = await llamarRevision(
        "kb/review.status",
        { kb_id: o.kb, node_id: o.nodo },
        o.pedir ?? ((u, i) => fetch(u, i)),
      );
      if (!vivo) return;
      const f = filaRevision(e);
      const enlace = document.createElement("a");
      enlace.href = o.revisiones;
      enlace.textContent = "Ver las revisiones";
      const partes: (string | Node)[] = [
        `Revisión: ${f.codigo === null ? "" : `${f.codigo} · `}${f.condicion}`,
      ];
      if (f.espera !== null) partes.push(document.createElement("br"), f.espera);
      partes.push(document.createElement("br"), enlace);
      fila.replaceChildren(...partes);
      fila.hidden = false;
    } catch {
      if (vivo) fila.hidden = true;
    }
  };
  void pintar();
  const alVolver = () => {
    void pintar();
  };
  addEventListener("focus", alVolver);
  return () => {
    vivo = false;
    removeEventListener("focus", alVolver);
  };
}
