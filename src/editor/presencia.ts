// SPDX-License-Identifier: GPL-3.0-or-later
// La presencia de MAE y las posiciones del editor. MAE pasa tal cual lo que cada cliente dice
// de su cursor: una fila y una columna, sin interpretarlas. El editor nativo de MAE manda la fila de
// su texto (ropey) y la columna en *bytes de UTF-8* desde el principio de la fila, y ropey corta
// filas en LF, CRLF (una sola vez), un CR suelto, VT, FF, NEL, U+2028 y U+2029. Se usa lo mismo,
// sobre el cuerpo del nodo (el Y.Text "body"), para que el día que el editor nativo mande posiciones
// sobre ese texto coincidan. Hoy no: el nativo enseña la fuente org del nodo (título, cajón y
// cuerpo), así que entre el nativo y el navegador los cursores no se corresponden.
//
// En CodeMirror (lineSeparator "\n") solo "\n" separa líneas; aquí las filas son las de ropey, que
// es lo que viaja. Una posición entre el \r y el \n de un CRLF es de la fila del \r (ropey corta
// después del \n).

/** Una posición como la entiende MAE: fila y columna en bytes de UTF-8 dentro de la fila. */
export interface FilaColumna {
  fila: number;
  columna: number;
}

const CORTES = new Set(["\n", "\r", "\u000b", "\u000c", "\u0085", "\u2028", "\u2029"]);

/** Si en `i` hay un corte de fila de ropey (el \r de un CRLF no: corta su \n). */
function corta(texto: string, i: number): boolean {
  const c = texto[i];
  if (c === undefined || !CORTES.has(c)) return false;
  return !(c === "\r" && texto[i + 1] === "\n");
}

/** Bytes de UTF-8 de una unidad UTF-16 en `i` (un par sustituto entero, 4; uno suelto, 3: U+FFFD). */
function bytes(texto: string, i: number): { bytes: number; unidades: number } {
  const u = texto.charCodeAt(i);
  if (u < 0x80) return { bytes: 1, unidades: 1 };
  if (u < 0x800) return { bytes: 2, unidades: 1 };
  if (u >= 0xd800 && u <= 0xdbff) {
    const v = texto.charCodeAt(i + 1);
    if (v >= 0xdc00 && v <= 0xdfff) return { bytes: 4, unidades: 2 };
  }
  return { bytes: 3, unidades: 1 };
}

/** De una posición (unidades UTF-16, como CodeMirror) a fila y columna de MAE. */
export function aFilaColumna(texto: string, pos: number): FilaColumna {
  if (!Number.isInteger(pos) || pos < 0 || pos > texto.length) {
    throw new RangeError(`posición ${String(pos)} fuera de un texto de ${String(texto.length)}`);
  }
  let fila = 0;
  let inicio = 0;
  for (let i = 0; i < pos; i++) {
    if (corta(texto, i)) {
      fila++;
      inicio = i + 1;
    }
  }
  let columna = 0;
  for (let i = inicio; i < pos;) {
    const b = bytes(texto, i);
    columna += b.bytes;
    i += b.unidades;
  }
  return { fila, columna };
}

/**
 * De fila y columna de MAE a una posición. Lo que viene de otro cliente puede no cuadrar con este
 * texto (otro texto, o uno que ya cambió): una fila de más va al final, una columna de más al final
 * de su fila, y una que cae en medio de un carácter, a su principio. Nunca parte un par sustituto.
 */
export function dePosicionMae(texto: string, { fila, columna }: FilaColumna): number {
  let i = 0;
  for (let f = 0; f < fila; f++) {
    while (i < texto.length && !corta(texto, i)) i++;
    if (i >= texto.length) return texto.length;
    i++;
  }
  let bytesHasta = 0;
  while (i < texto.length && !corta(texto, i)) {
    const b = bytes(texto, i);
    if (bytesHasta + b.bytes > columna) break;
    bytesHasta += b.bytes;
    i += b.unidades;
  }
  return i;
}

/** Lo que MAE reparte de un cliente (EditorEvent::AwarenessUpdate), ya leído. */
export interface PresenciaMae {
  /** La sesión del demonio de quien la manda. */
  cliente: number;
  /** La etiqueta verificada de su identidad (MAE pone la suya: no la que diga el cliente). */
  nombre: string;
  cursor: FilaColumna;
  /** [desde, hasta], o nada sin selección. */
  seleccion?: [FilaColumna, FilaColumna];
}

/** El estado que se manda en sync/awareness. */
export function estadoAwareness(
  nombre: string,
  cursor: FilaColumna,
  seleccion: [FilaColumna, FilaColumna] | undefined,
): Record<string, unknown> {
  return {
    user_name: nombre,
    cursor_row: cursor.fila,
    cursor_col: cursor.columna,
    selection: seleccion
      ? [seleccion[0].fila, seleccion[0].columna, seleccion[1].fila, seleccion[1].columna]
      : null,
    mode: "insert",
  };
}

const natural = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

/** Lee los datos de un awareness_update; lo que no tenga la forma esperada, nada. */
export function leerPresencia(datos: Record<string, unknown>): PresenciaMae | undefined {
  const { client_id: cliente, user_name: nombre, cursor_row: fila, cursor_col: columna } = datos;
  if (!natural(cliente) || typeof nombre !== "string" || !natural(fila) || !natural(columna)) {
    return undefined;
  }
  const s = datos["selection"];
  let seleccion: [FilaColumna, FilaColumna] | undefined;
  if (Array.isArray(s) && s.length === 4 && s.every(natural)) {
    const [a, b, c, d] = s as [number, number, number, number];
    seleccion = [
      { fila: a, columna: b },
      { fila: c, columna: d },
    ];
  } else if (s !== null && s !== undefined) {
    return undefined;
  }
  return { cliente, nombre, cursor: { fila, columna }, ...(seleccion ? { seleccion } : {}) };
}
