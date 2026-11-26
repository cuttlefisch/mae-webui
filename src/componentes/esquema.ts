// SPDX-License-Identifier: GPL-3.0-or-later
// El esquema de un texto org (ADR-0019: el índice de la página, del spike de UX): sus encabezados, con
// su nivel y su línea, y una lista que lleva a cada uno. Lo puro (esquemaDe) va con sus pruebas
// (pruebas/unidad/esquema.test.ts); la lista solo pinta y avisa.

export interface Encabezado {
  /** El número de estrellas. */
  nivel: number;
  /** El título, sin las estrellas, la palabra TODO/DONE, la prioridad ni las etiquetas. */
  titulo: string;
  /** La línea (desde 1). */
  linea: number;
}

const ENCABEZADO = /^(\*+)[ \t]+(.*?)[ \t]*$/;
const PALABRA = /^(?:TODO|DONE|NEXT|WAIT|HOLD|CANCELLED|CANCELED)[ \t]+/;
const PRIORIDAD = /^\[#[A-Z0-9]\][ \t]+/;
const ETIQUETAS = /[ \t]+:[\p{L}\p{N}_@#%:]+:$/u;
const INICIO_BLOQUE = /^[ \t]*#\+begin_(\S+)/i;

/** Los encabezados de `texto`, en orden; los de dentro de un bloque (#+begin_…/#+end_…) no cuentan. */
export function esquemaDe(texto: string): Encabezado[] {
  const out: Encabezado[] = [];
  let bloque: string | null = null;
  const lineas = texto.split(/\r\n|\r|\n/);
  for (let i = 0; i < lineas.length; i++) {
    const l = lineas[i] ?? "";
    if (bloque !== null) {
      if (new RegExp(`^[ \\t]*#\\+end_${bloque}\\b`, "i").test(l)) bloque = null;
      continue;
    }
    const b = INICIO_BLOQUE.exec(l);
    if (b?.[1] !== undefined) {
      bloque = b[1].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      continue;
    }
    const m = ENCABEZADO.exec(l);
    if (m?.[1] === undefined) continue;
    const titulo = (m[2] ?? "").replace(PALABRA, "").replace(PRIORIDAD, "").replace(ETIQUETAS, "");
    out.push({ nivel: m[1].length, titulo: titulo.trim(), linea: i + 1 });
  }
  return out;
}

/**
 * Pinta `encabezados` en `lista` (un botón por encabezado, con data-nivel) y `n` en `contador`; un clic
 * llama a `ir` con su línea. Solo texto (textContent).
 */
export function pintarEsquema(
  lista: HTMLElement,
  contador: HTMLElement | null,
  encabezados: readonly Encabezado[],
  ir: (linea: number) => void,
): void {
  lista.replaceChildren(
    ...encabezados.map((e) => {
      const li = document.createElement("li");
      li.dataset["nivel"] = String(Math.min(e.nivel, 6));
      const b = document.createElement("button");
      b.type = "button";
      b.className = "esquema-entrada";
      b.textContent = e.titulo === "" ? "(sin título)" : e.titulo;
      b.addEventListener("click", () => {
        ir(e.linea);
      });
      li.append(b);
      return li;
    }),
  );
  if (contador !== null) contador.textContent = String(encabezados.length);
}
