// SPDX-License-Identifier: GPL-3.0-or-later
// mae-org da posiciones en bytes UTF-8; CodeMirror y el DOM, en unidades UTF-16 (ADR-0003). La
// conversión se hace aquí, una vez, en el borde.

/**
 * Devuelve una función que convierte un desplazamiento en bytes UTF-8 de `texto` en el índice
 * UTF-16 equivalente. Falla con RangeError si el byte cae en mitad de un carácter o fuera del texto:
 * una posición así es un error de quien la da, no algo que redondear en silencio.
 */
export function conversorUtf8aUtf16(texto: string): (byte: number) => number {
  // Límites de carácter: bytes[k] y unidades[k] son los desplazamientos del k-ésimo punto de código.
  const bytes: number[] = [0];
  const unidades: number[] = [0];
  let b = 0;
  let u = 0;
  for (const caracter of texto) {
    const punto = caracter.codePointAt(0) ?? 0;
    b += punto < 0x80 ? 1 : punto < 0x800 ? 2 : punto < 0x10000 ? 3 : 4;
    u += caracter.length;
    bytes.push(b);
    unidades.push(u);
  }
  return (byte: number): number => {
    let bajo = 0;
    let alto = bytes.length - 1;
    while (bajo <= alto) {
      const medio = (bajo + alto) >> 1;
      const valor = bytes[medio] ?? 0;
      if (valor === byte) return unidades[medio] ?? 0;
      if (valor < byte) bajo = medio + 1;
      else alto = medio - 1;
    }
    throw new RangeError(`el byte ${String(byte)} no es un límite de carácter del texto`);
  };
}
