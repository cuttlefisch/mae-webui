// SPDX-License-Identifier: GPL-3.0-or-later
// mae-org da posiciones en bytes UTF-8; CodeMirror y el DOM, en unidades UTF-16 (ADR-0003). La
// conversión se hace aquí, una vez, en el borde.

/** Un byte que no es límite de carácter. */
const NO_ES_LIMITE = 0xffffffff;

/**
 * Los bytes UTF-8 del carácter que empieza en la unidad `i` de `texto`, y cuántas unidades ocupa (un par
 * sustituto: 4 bytes y 2 unidades).
 */
function bytesDe(texto: string, i: number): { bytes: number; unidades: number } {
  const c = texto.charCodeAt(i);
  if (c < 0x80) return { bytes: 1, unidades: 1 };
  if (c < 0x800) return { bytes: 2, unidades: 1 };
  if (c >= 0xd800 && c <= 0xdbff) {
    const d = texto.charCodeAt(i + 1);
    if (d >= 0xdc00 && d <= 0xdfff) return { bytes: 4, unidades: 2 };
  }
  // Un sustituto suelto se codifica como U+FFFD (3 bytes), como lo hace TextEncoder.
  return { bytes: 3, unidades: 1 };
}

/**
 * Devuelve una función que convierte un desplazamiento en bytes UTF-8 de `texto` en el índice
 * UTF-16 equivalente. Falla con RangeError si el byte cae en mitad de un carácter o fuera del texto:
 * una posición así es un error de quien la da, no algo que redondear en silencio.
 *
 * Una tabla indexada por byte (O(1) por consulta, una pasada para llenarla); si todo es ASCII, la
 * identidad. Lo propuso MAE: la conversión era la mayor parte de lo nuestro.
 */
export function conversorUtf8aUtf16(texto: string): (byte: number) => number {
  let total = 0;
  for (let i = 0; i < texto.length;) {
    const { bytes, unidades } = bytesDe(texto, i);
    total += bytes;
    i += unidades;
  }
  const fuera = (byte: number) =>
    new RangeError(`el byte ${String(byte)} no es un límite de carácter del texto`);
  if (total === texto.length) {
    return (byte: number): number => {
      if (!Number.isInteger(byte) || byte < 0 || byte > total) throw fuera(byte);
      return byte;
    };
  }
  const tabla = new Uint32Array(total + 1).fill(NO_ES_LIMITE);
  let b = 0;
  for (let i = 0; i < texto.length;) {
    tabla[b] = i;
    const { bytes, unidades } = bytesDe(texto, i);
    b += bytes;
    i += unidades;
  }
  tabla[total] = texto.length;
  return (byte: number): number => {
    const u = Number.isInteger(byte) && byte >= 0 && byte <= total ? tabla[byte] : undefined;
    if (u === undefined || u === NO_ES_LIMITE) throw fuera(byte);
    return u;
  };
}
