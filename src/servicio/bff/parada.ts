// SPDX-License-Identifier: GPL-3.0-or-later
// Cómo para el servidor (principal.ts, con SIGTERM o SIGINT), aparte para probarlo sin señales ni
// procesos: la primera señal cierra (crearServidor().cerrar), las demás no hacen nada; lo que aún está a
// medias a los GRACIA_MS se corta; si a los PLAZO_PARADA_MS el servidor no ha acabado, se sale con 1.
import { PLAZO_DEMONIO_MS } from "./lector.ts";
import { PLAZO_CIERRE_MS } from "./ws.ts";

/**
 * Lo que tiene una petición a medias para acabar: lo mismo que el lector espera al demonio (una página
 * pedida justo antes de parar llega entera). Después, se cortan todas las conexiones.
 */
export const GRACIA_MS = PLAZO_DEMONIO_MS;
/**
 * Lo más que se espera: la gracia, más el cierre de un WebSocket (ws.ts), más un margen. Por debajo
 * de los 20 s que docs/despliegue.org pide al orquestador antes de matar.
 */
export const PLAZO_PARADA_MS = GRACIA_MS + PLAZO_CIERRE_MS + 3_000;

export interface OpcionesParada {
  plazoMs?: number;
  graciaMs?: number;
  /** Sale del proceso con `codigo` (process.exit en principal.ts). */
  salir(codigo: number): void;
  /** Una línea de estado al registro. */
  registro(linea: string): void;
}

/** La función que atiende cada señal. */
export function crearParada(
  servidor: { once(evento: "close", f: () => void): unknown; closeAllConnections(): void },
  cerrar: () => void,
  o: OpcionesParada,
): (senal: string) => void {
  let parando = false;
  return (senal) => {
    if (parando) return;
    parando = true;
    o.registro(`servidor: ${senal}: se deja de aceptar y se cierra`);
    servidor.once("close", () => {
      o.registro("servidor: cerrado");
      o.salir(0);
    });
    cerrar();
    setTimeout(() => {
      servidor.closeAllConnections();
    }, o.graciaMs ?? GRACIA_MS).unref();
    setTimeout(() => {
      o.registro("servidor: aún había conexiones al acabar el plazo; se cortan");
      o.salir(1);
    }, o.plazoMs ?? PLAZO_PARADA_MS).unref();
  };
}
