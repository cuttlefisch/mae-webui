// SPDX-License-Identifier: GPL-3.0-or-later
// Marcos del sobre de MAE sobre TCP: `Content-Length: N\r\n\r\n` y N bytes de JSON, como LSP. El
// demonio responde siempre así (shared/mcp/src/lib.rs de MAE); nosotros enviamos igual. TLS entrega
// los bytes en trozos arbitrarios: la cabecera y el cuerpo llegan a menudo por separado.

/** Lo mismo que acepta el demonio por mensaje entrante (10 MiB): lo más que se le manda. */
export const MAX_CUERPO = 10 * 1024 * 1024;
/** El tope del cuerpo de un nodo en MAE (ADR-109 D6): 10 MiB. */
export const TOPE_NODO_MAE = 10 * 1024 * 1024;
/**
 * Lo más que se lee de un mensaje del demonio. Lo que manda puede pasar de MAX_CUERPO (ese tope es
 * solo de entrada): kb/node_fetch de un nodo en su tope lleva su estado en base64 (×4/3), y 1 MiB más
 * para el sobre y lo que añade Yjs. MAE va a poner su tope de salida en session/hello con la misma
 * cuenta; si da otro número, se sigue el suyo.
 */
export const MAX_RECIBIDO = Math.ceil(TOPE_NODO_MAE / 3) * 4 + 1024 * 1024;
/** Una cabecera más larga no es un marco: el demonio corta en 16 KB. */
const MAX_CABECERA = 16 * 1024;
const FIN_CABECERA = Buffer.from("\r\n\r\n");
const UTF8_ESTRICTO = new TextDecoder("utf-8", { fatal: true });

export class MarcoInvalido extends Error {
  override name = "MarcoInvalido";
}

/** Un mensaje JSON en su marco. */
export function enmarcar(mensaje: unknown): Buffer {
  const cuerpo = Buffer.from(JSON.stringify(mensaje), "utf8");
  if (cuerpo.length > MAX_CUERPO) {
    throw new MarcoInvalido(
      `mensaje de ${String(cuerpo.length)} bytes: más de ${String(MAX_CUERPO)}`,
    );
  }
  return Buffer.concat([Buffer.from(`Content-Length: ${String(cuerpo.length)}\r\n\r\n`), cuerpo]);
}

/**
 * Junta los trozos que llegan y devuelve los mensajes completos, en orden. Un marco mal formado es
 * un error definitivo: el flujo ya no se puede resincronizar y la conexión se cierra.
 */
export class LectorMarcos {
  private pendiente: Buffer = Buffer.alloc(0);

  empujar(trozo: Buffer): unknown[] {
    this.pendiente = this.pendiente.length === 0 ? trozo : Buffer.concat([this.pendiente, trozo]);
    const mensajes: unknown[] = [];
    for (;;) {
      const fin = this.pendiente.indexOf(FIN_CABECERA);
      if (fin > MAX_CABECERA || (fin < 0 && this.pendiente.length > MAX_CABECERA)) {
        throw new MarcoInvalido("cabecera de más de 16 KB");
      }
      if (fin < 0) return mensajes;
      const largo = longitud(this.pendiente.subarray(0, fin).toString("latin1"));
      const inicio = fin + FIN_CABECERA.length;
      if (this.pendiente.length < inicio + largo) return mensajes;
      const bytes = this.pendiente.subarray(inicio, inicio + largo);
      this.pendiente = this.pendiente.subarray(inicio + largo);
      let cuerpo: string;
      try {
        cuerpo = UTF8_ESTRICTO.decode(bytes);
      } catch {
        throw new MarcoInvalido("el cuerpo no es UTF-8 válido");
      }
      try {
        mensajes.push(JSON.parse(cuerpo));
      } catch {
        throw new MarcoInvalido("el cuerpo no es JSON");
      }
    }
  }
}

function longitud(cabecera: string): number {
  let largo: number | undefined;
  for (const linea of cabecera.split("\r\n")) {
    const dos = linea.indexOf(":");
    if (dos < 0) throw new MarcoInvalido(`línea de cabecera sin dos puntos: ${linea}`);
    if (linea.slice(0, dos).trim().toLowerCase() !== "content-length") continue;
    if (largo !== undefined) throw new MarcoInvalido("Content-Length repetido");
    const valor = linea.slice(dos + 1).trim();
    if (!/^[0-9]+$/.test(valor))
      throw new MarcoInvalido(`Content-Length no es un número: ${valor}`);
    largo = Number(valor);
  }
  if (largo === undefined) throw new MarcoInvalido("marco sin Content-Length");
  if (largo > MAX_RECIBIDO) {
    throw new MarcoInvalido(`marco de ${String(largo)} bytes: más de ${String(MAX_RECIBIDO)}`);
  }
  return largo;
}
