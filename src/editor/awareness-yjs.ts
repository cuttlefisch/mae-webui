// SPDX-License-Identifier: GPL-3.0-or-later
// La presencia en la codificación de y-protocols (awareness), la que MAE pide a los navegadores por C
// (ADR-099, enmienda 1, B5): un update es una lista de clientes, cada uno con su clientID, su reloj y
// su estado en JSON (null: se fue). MAE la descodifica para acotarla y comprobar que cada clientID es
// de quien la manda, y la pasa tal cual a los demás, con el principal sellado de cada clientID.
//
// Sin la dependencia de y-protocols: es poco, y lo que se descodifica viene de otros, así que va
// acotado (como MAE: 16 clientes como mucho; los números, enteros seguros de JS).
//
// Formato (lib0): varUint(n); n veces varUint(clientID), varUint(reloj), varString(JSON del estado).
// varUint: 7 bits por byte, del menos significativo al más, con el bit alto de «sigue».

/** Lo más que se acepta en un update (lo mismo que MAE: MAX_AWARENESS_CLIENTS). */
export const MAX_CLIENTES_AWARENESS = 16;

export interface ClienteAwareness {
  cliente: number;
  reloj: number;
  /** El estado ya leído del JSON (null: el cliente se fue). */
  estado: unknown;
}

function escribirVarUint(salida: number[], n: number): void {
  if (!Number.isSafeInteger(n) || n < 0) throw new RangeError(`no es un natural: ${String(n)}`);
  let v = n;
  while (v > 0x7f) {
    salida.push(0x80 | (v % 0x80));
    v = Math.floor(v / 0x80);
  }
  salida.push(v);
}

/** Un update con los clientes dados. */
export function codificarAwareness(clientes: readonly ClienteAwareness[]): Uint8Array {
  const salida: number[] = [];
  escribirVarUint(salida, clientes.length);
  const utf8 = new TextEncoder();
  for (const c of clientes) {
    escribirVarUint(salida, c.cliente);
    escribirVarUint(salida, c.reloj);
    const json = utf8.encode(JSON.stringify(c.estado ?? null));
    escribirVarUint(salida, json.length);
    for (const b of json) salida.push(b);
  }
  return Uint8Array.from(salida);
}

class Lector {
  private i = 0;
  private readonly b: Uint8Array;
  constructor(b: Uint8Array) {
    this.b = b;
  }
  varUint(): number {
    let n = 0;
    let factor = 1;
    for (;;) {
      const byte = this.b[this.i++];
      if (byte === undefined) throw new RangeError("el update se acaba a medias");
      n += (byte & 0x7f) * factor;
      if (!Number.isSafeInteger(n)) throw new RangeError("un número más grande de lo que cabe");
      if ((byte & 0x80) === 0) return n;
      factor *= 0x80;
    }
  }
  bytes(n: number): Uint8Array {
    if (this.i + n > this.b.length) throw new RangeError("el update se acaba a medias");
    const r = this.b.subarray(this.i, this.i + n);
    this.i += n;
    return r;
  }
  get fin(): boolean {
    return this.i >= this.b.length;
  }
}

/**
 * Los clientes de un update. Lo que no tiene la forma (cortado, con bytes de más, más de
 * MAX_CLIENTES_AWARENESS clientes) lanza; un estado que no es JSON también.
 */
export function descodificarAwareness(update: Uint8Array): ClienteAwareness[] {
  const l = new Lector(update);
  const n = l.varUint();
  if (n > MAX_CLIENTES_AWARENESS) throw new RangeError(`demasiados clientes: ${String(n)}`);
  const utf8 = new TextDecoder("utf-8", { fatal: true });
  const clientes: ClienteAwareness[] = [];
  for (let k = 0; k < n; k++) {
    const cliente = l.varUint();
    const reloj = l.varUint();
    const json = utf8.decode(l.bytes(l.varUint()));
    clientes.push({ cliente, reloj, estado: JSON.parse(json) as unknown });
  }
  if (!l.fin) throw new RangeError("bytes de más después de los clientes");
  return clientes;
}
