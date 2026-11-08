// SPDX-License-Identifier: GPL-3.0-or-later
// De Y.Text a cambios de CodeMirror y vuelta. Las dos cuentan en unidades UTF-16, así que las
// posiciones pasan sin convertir.
import { ChangeSet, type ChangeSpec } from "@codemirror/state";
import type * as Y from "yjs";

/** Un delta de Y.Text (lo que da un YTextEvent): conservar, insertar o borrar, en orden. */
export type DeltaTexto = readonly {
  retain?: number | undefined;
  insert?: unknown;
  delete?: number | undefined;
}[];

/**
 * El delta de un cambio de Y.Text como ChangeSet sobre el texto de antes (de `longitudAntes`
 * unidades). Las posiciones de un ChangeSet son las del texto de antes: insertar no avanza, conservar
 * y borrar sí.
 */
export function deltaAChangeSet(delta: DeltaTexto, longitudAntes: number): ChangeSet {
  const cambios: ChangeSpec[] = [];
  let pos = 0;
  for (const op of delta) {
    if (op.retain !== undefined) {
      pos += op.retain;
    } else if (op.insert !== undefined) {
      if (typeof op.insert !== "string") throw new TypeError("el cuerpo solo lleva texto");
      cambios.push({ from: pos, insert: op.insert });
    } else if (op.delete !== undefined) {
      cambios.push({ from: pos, to: pos + op.delete });
      pos += op.delete;
    }
  }
  if (pos > longitudAntes) {
    throw new RangeError(
      `el delta recorre ${String(pos)} unidades de un texto de ${String(longitudAntes)}`,
    );
  }
  // "\n" como separador: sin él, ChangeSet.of parte también por "\r" y lo convierte en salto.
  return ChangeSet.of(cambios, longitudAntes, "\n");
}

/**
 * Aplica un ChangeSet a un Y.Text (dentro de la transacción de quien llama). De atrás adelante, para
 * que las posiciones del texto de antes sigan valiendo.
 */
function tramosDe(
  texto: Y.Text,
  changes: ChangeSet,
): { desde: number; hasta: number; insertar: string }[] {
  if (changes.length !== texto.length) {
    throw new RangeError(
      `un cambio para un texto de ${String(changes.length)} sobre uno de ${String(texto.length)}`,
    );
  }
  const tramos: { desde: number; hasta: number; insertar: string }[] = [];
  changes.iterChanges((desde, hasta, _desdeB, _hastaB, insertado) => {
    tramos.push({ desde, hasta, insertar: insertado.sliceString(0, insertado.length, "\n") });
  });
  return tramos;
}

export function aplicarAYText(texto: Y.Text, changes: ChangeSet): void {
  const tramos = tramosDe(texto, changes);
  for (let i = tramos.length - 1; i >= 0; i--) {
    const t = tramos[i];
    if (t === undefined) continue;
    if (t.hasta > t.desde) texto.delete(t.desde, t.hasta - t.desde);
    if (t.insertar.length > 0) texto.insert(t.desde, t.insertar);
  }
}

/**
 * Como aplicarAYText, pero en partes: cada borrado, y cada trozo de hasta `maxUnidades` unidades UTF-16
 * de lo que se inserta, en su propia transacción (`enTransaccion`), para que ningún cambio de Yjs pase
 * de un tamaño. Nunca parte un par sustituto.
 */
export function aplicarAYTextPorPartes(
  texto: Y.Text,
  changes: ChangeSet,
  maxUnidades: number,
  enTransaccion: (f: () => void) => void,
): void {
  if (!(maxUnidades >= 2)) throw new RangeError("maxUnidades tiene que ser al menos 2");
  const tramos = tramosDe(texto, changes);
  for (let i = tramos.length - 1; i >= 0; i--) {
    const t = tramos[i];
    if (t === undefined) continue;
    if (t.hasta > t.desde) {
      enTransaccion(() => {
        texto.delete(t.desde, t.hasta - t.desde);
      });
    }
    for (let desde = 0; desde < t.insertar.length;) {
      let hasta = Math.min(desde + maxUnidades, t.insertar.length);
      const ultima = t.insertar.charCodeAt(hasta - 1);
      if (hasta < t.insertar.length && ultima >= 0xd800 && ultima <= 0xdbff) hasta--;
      const trozo = t.insertar.slice(desde, hasta);
      const pos = t.desde + desde;
      enTransaccion(() => {
        texto.insert(pos, trozo);
      });
      desde = hasta;
    }
  }
}
